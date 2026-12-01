// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Like {
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title CapFleet — deterministic spend caps for fleets of AI agents.
/// @notice Agents only *propose* spends by signing EIP-712 SpendIntents. This contract
/// owns every spend decision: it verifies the signature, the policy version, the
/// recipient allowlist, the category permission, and five caps (per-transaction,
/// agent epoch, category epoch, recipient epoch, fleet epoch) plus a velocity cap,
/// atomically, before any token moves. Refusals emit `SpendBlocked` with a reason
/// code, so every denied attempt is on the permanent record.
///
/// Safety owner, one line: deterministic Solidity in `requestSpend` / `reserve`
/// decides; the model only signs proposals. A compromised agent key is still bound
/// by the same caps, because the caps live here, not in the agent.
///
/// Human role: the Fleet Governor sets caps, approves timelocked cap raises,
/// reviews quarantines, and can revoke an agent instantly. Cap *decreases* apply
/// immediately; cap *raises* wait out a timelock, so a compromised governor key
/// cannot instantly raise limits either.
contract CapFleet {
    // ------------------------------------------------------------------ types

    enum Reason {
        None,
        ZeroAmount,
        BadSignature,
        Expired,
        Replay,
        PolicyVersionMismatch,
        AgentInactive,
        AgentRevoked,
        Quarantined,
        RecipientNotAllowed,
        CategoryInactive,
        CategoryNotAllowed,
        PerTxCap,
        VelocityCap,
        AgentEpochCap,
        CategoryCap,
        RecipientCap,
        FleetCap,
        InsufficientTreasury
    }

    enum ReservationState {
        None,
        Reserved,
        Settled,
        Released,
        Expired
    }

    struct Agent {
        address wallet;
        bool exists;
        bool active;
        bool revoked;
        uint256 perTxCap;
        uint256 epochCap;
        uint256 velocityCap; // max approved+reserved intents per epoch
        uint256 blockedStreak; // consecutive valid-signature blocks
        uint256 quarantinedUntil;
        uint256 policyVersion;
        bytes32 policyHash;
    }

    struct Category {
        bool exists;
        bool active;
        uint256 epochCap;
    }

    struct Recipient {
        bool allowed;
        uint256 epochCap;
    }

    struct SpendIntent {
        bytes32 agentId;
        address recipient;
        uint256 amount;
        bytes32 category;
        bytes32 purposeHash;
        uint256 nonce;
        uint256 expiry;
        uint256 policyVersion;
    }

    struct Reservation {
        bytes32 agentId;
        address recipient;
        uint256 amount;
        bytes32 category;
        uint256 epoch;
        uint256 expiry;
        ReservationState state;
        uint256 policyVersion;
    }

    struct PendingAgentCaps {
        bool exists;
        uint256 perTxCap;
        uint256 epochCap;
        uint256 velocityCap;
        uint256 executeAfter;
    }

    struct PendingCap {
        bool exists;
        uint256 cap;
        uint256 executeAfter;
    }

    // ------------------------------------------------------------------ state

    IERC20Like public immutable token;
    address public governor;

    uint256 public immutable windowSeconds; // epoch length, e.g. 86400 = 1 day
    uint256 public immutable capRaiseDelay; // timelock for cap raises
    uint256 public blockedThreshold; // consecutive blocks that trigger quarantine
    uint256 public quarantineCooldown; // quarantine duration

    uint256 public fleetEpochCap;
    PendingCap public pendingFleetCap;

    mapping(bytes32 => Agent) public agents;
    mapping(bytes32 => PendingAgentCaps) public pendingAgentCaps;
    mapping(bytes32 => Category) public categories;
    mapping(bytes32 => PendingCap) public pendingCategoryCaps;
    mapping(address => Recipient) public recipients;
    mapping(bytes32 => mapping(bytes32 => bool)) public agentCategoryAllowed;

    mapping(bytes32 => bool) public usedIntents;
    mapping(bytes32 => Reservation) public reservations;
    uint256 public reservationNonce;
    uint256 public totalReserved; // sum of all live reservations (treasury backing)

    // usage accounting: spent + reserved both count against caps
    mapping(bytes32 => mapping(uint256 => uint256)) public agentSpent;
    mapping(bytes32 => mapping(uint256 => uint256)) public agentReserved;
    mapping(bytes32 => mapping(uint256 => uint256)) public agentCount;
    mapping(bytes32 => mapping(uint256 => uint256)) public categorySpent;
    mapping(bytes32 => mapping(uint256 => uint256)) public categoryReserved;
    mapping(address => mapping(uint256 => uint256)) public recipientSpent;
    mapping(address => mapping(uint256 => uint256)) public recipientReserved;
    mapping(uint256 => uint256) public fleetSpent;
    mapping(uint256 => uint256) public fleetReserved;

    bool private _locked;

    // ------------------------------------------------------------------ EIP-712

    bytes32 public immutable DOMAIN_SEPARATOR;
    bytes32 private constant INTENT_TYPEHASH =
        keccak256(
            "SpendIntent(bytes32 agentId,address recipient,uint256 amount,bytes32 category,bytes32 purposeHash,uint256 nonce,uint256 expiry,uint256 policyVersion)"
        );

    // ------------------------------------------------------------------ events

    event AgentRegistered(bytes32 indexed agentId, address indexed wallet, uint256 perTxCap, uint256 epochCap, uint256 velocityCap);
    event CapsUpdated(bytes32 indexed agentId, uint256 perTxCap, uint256 epochCap, uint256 velocityCap, uint256 policyVersion);
    event CapRaiseProposed(bytes32 indexed agentId, uint256 perTxCap, uint256 epochCap, uint256 velocityCap, uint256 executeAfter);
    event CapRaiseExecuted(bytes32 indexed agentId, uint256 policyVersion);
    event CategorySet(bytes32 indexed category, uint256 epochCap, bool active);
    event CategoryCapRaiseProposed(bytes32 indexed category, uint256 cap, uint256 executeAfter);
    event FleetCapUpdated(uint256 cap);
    event FleetCapRaiseProposed(uint256 cap, uint256 executeAfter);
    event RecipientSet(address indexed recipient, bool allowed, uint256 epochCap);
    event AgentCategorySet(bytes32 indexed agentId, bytes32 indexed category, bool allowed);
    event AgentActiveSet(bytes32 indexed agentId, bool active);
    event AgentRevoked(bytes32 indexed agentId);
    event AgentQuarantined(bytes32 indexed agentId, uint256 until, uint256 blockedStreak);
    event QuarantineLifted(bytes32 indexed agentId);
    event SpendApproved(bytes32 indexed agentId, address indexed recipient, uint256 amount, bytes32 category, bytes32 receiptHash, bytes32 intentHash);
    event SpendBlocked(bytes32 indexed agentId, address indexed recipient, uint256 amount, bytes32 category, Reason reason, bytes32 intentHash);
    event SpendReserved(bytes32 indexed reservationId, bytes32 indexed agentId, address recipient, uint256 amount, bytes32 category, uint256 expiry);
    event ReservationSettled(bytes32 indexed reservationId, bytes32 receiptHash);
    event ReservationReleased(bytes32 indexed reservationId);
    event ReservationExpired(bytes32 indexed reservationId);
    event GovernorshipTransferred(address indexed previousGovernor, address indexed newGovernor);

    // ------------------------------------------------------------------ modifiers

    modifier onlyGovernor() {
        require(msg.sender == governor, "not governor");
        _;
    }

    modifier nonReentrant() {
        require(!_locked, "reentrant");
        _locked = true;
        _;
        _locked = false;
    }

    constructor(
        address token_,
        uint256 windowSeconds_,
        uint256 capRaiseDelay_,
        uint256 blockedThreshold_,
        uint256 quarantineCooldown_,
        uint256 fleetEpochCap_
    ) {
        require(token_ != address(0), "token zero");
        require(windowSeconds_ > 0, "window zero");
        token = IERC20Like(token_);
        governor = msg.sender;
        windowSeconds = windowSeconds_;
        capRaiseDelay = capRaiseDelay_;
        blockedThreshold = blockedThreshold_;
        quarantineCooldown = quarantineCooldown_;
        fleetEpochCap = fleetEpochCap_;

        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256(bytes("CapFleet")),
                keccak256(bytes("1")),
                block.chainid,
                address(this)
            )
        );
    }

    // ------------------------------------------------------------------ governor: setup

    function transferGovernorship(address newGovernor) external onlyGovernor {
        require(newGovernor != address(0), "zero");
        emit GovernorshipTransferred(governor, newGovernor);
        governor = newGovernor;
    }

    function setQuarantineParams(uint256 threshold, uint256 cooldown) external onlyGovernor {
        blockedThreshold = threshold;
        quarantineCooldown = cooldown;
    }

    function registerAgent(
        bytes32 agentId,
        address wallet,
        uint256 perTxCap,
        uint256 epochCap,
        uint256 velocityCap
    ) external onlyGovernor {
        require(!agents[agentId].exists, "agent exists");
        require(wallet != address(0), "wallet zero");
        Agent storage a = agents[agentId];
        a.wallet = wallet;
        a.exists = true;
        a.active = true;
        a.revoked = false;
        a.perTxCap = perTxCap;
        a.epochCap = epochCap;
        a.velocityCap = velocityCap;
        a.policyVersion = 1;
        a.policyHash = _policyHash(agentId, a);
        emit AgentRegistered(agentId, wallet, perTxCap, epochCap, velocityCap);
    }

    /// @notice Cap decreases apply immediately; any increase is timelocked.
    function setAgentCaps(bytes32 agentId, uint256 perTxCap, uint256 epochCap, uint256 velocityCap) external onlyGovernor {
        Agent storage a = agents[agentId];
        require(a.exists, "no agent");
        if (perTxCap > a.perTxCap || epochCap > a.epochCap || velocityCap > a.velocityCap) {
            pendingAgentCaps[agentId] = PendingAgentCaps({
                exists: true,
                perTxCap: perTxCap,
                epochCap: epochCap,
                velocityCap: velocityCap,
                executeAfter: block.timestamp + capRaiseDelay
            });
            emit CapRaiseProposed(agentId, perTxCap, epochCap, velocityCap, block.timestamp + capRaiseDelay);
        } else {
            _applyAgentCaps(agentId, perTxCap, epochCap, velocityCap);
        }
    }

    function executeCapRaise(bytes32 agentId) external onlyGovernor {
        PendingAgentCaps memory p = pendingAgentCaps[agentId];
        require(p.exists, "no pending raise");
        require(block.timestamp >= p.executeAfter, "timelock");
        delete pendingAgentCaps[agentId];
        _applyAgentCaps(agentId, p.perTxCap, p.epochCap, p.velocityCap);
        emit CapRaiseExecuted(agentId, agents[agentId].policyVersion);
    }

    function _applyAgentCaps(bytes32 agentId, uint256 perTxCap, uint256 epochCap, uint256 velocityCap) internal {
        Agent storage a = agents[agentId];
        a.perTxCap = perTxCap;
        a.epochCap = epochCap;
        a.velocityCap = velocityCap;
        a.policyVersion += 1;
        a.policyHash = _policyHash(agentId, a);
        emit CapsUpdated(agentId, perTxCap, epochCap, velocityCap, a.policyVersion);
    }

    function setCategory(bytes32 category, uint256 epochCap, bool active) external onlyGovernor {
        Category storage c = categories[category];
        if (c.exists && epochCap > c.epochCap) {
            pendingCategoryCaps[category] = PendingCap({
                exists: true,
                cap: epochCap,
                executeAfter: block.timestamp + capRaiseDelay
            });
            c.active = active;
            emit CategoryCapRaiseProposed(category, epochCap, block.timestamp + capRaiseDelay);
            emit CategorySet(category, c.epochCap, active);
        } else {
            c.exists = true;
            c.active = active;
            c.epochCap = epochCap;
            emit CategorySet(category, epochCap, active);
        }
    }

    function executeCategoryCapRaise(bytes32 category) external onlyGovernor {
        PendingCap memory p = pendingCategoryCaps[category];
        require(p.exists, "no pending raise");
        require(block.timestamp >= p.executeAfter, "timelock");
        delete pendingCategoryCaps[category];
        categories[category].epochCap = p.cap;
        emit CategorySet(category, p.cap, categories[category].active);
    }

    function setFleetCap(uint256 cap) external onlyGovernor {
        if (cap > fleetEpochCap) {
            pendingFleetCap = PendingCap({exists: true, cap: cap, executeAfter: block.timestamp + capRaiseDelay});
            emit FleetCapRaiseProposed(cap, block.timestamp + capRaiseDelay);
        } else {
            fleetEpochCap = cap;
            emit FleetCapUpdated(cap);
        }
    }

    function executeFleetCapRaise() external onlyGovernor {
        require(pendingFleetCap.exists, "no pending raise");
        require(block.timestamp >= pendingFleetCap.executeAfter, "timelock");
        fleetEpochCap = pendingFleetCap.cap;
        delete pendingFleetCap;
        emit FleetCapUpdated(fleetEpochCap);
    }

    /// @notice Recipient allowlist changes are governor decisions and apply immediately.
    /// Removing a recipient is instant; this is the fastest kill switch for a bad payee.
    function setRecipient(address recipient, bool allowed, uint256 epochCap) external onlyGovernor {
        recipients[recipient] = Recipient({allowed: allowed, epochCap: epochCap});
        emit RecipientSet(recipient, allowed, epochCap);
    }

    function setAgentCategory(bytes32 agentId, bytes32 category, bool allowed) external onlyGovernor {
        require(agents[agentId].exists, "no agent");
        agentCategoryAllowed[agentId][category] = allowed;
        emit AgentCategorySet(agentId, category, allowed);
    }

    function setAgentActive(bytes32 agentId, bool active) external onlyGovernor {
        require(agents[agentId].exists, "no agent");
        agents[agentId].active = active;
        emit AgentActiveSet(agentId, active);
    }

    function revokeAgent(bytes32 agentId) external onlyGovernor {
        require(agents[agentId].exists, "no agent");
        agents[agentId].revoked = true;
        agents[agentId].active = false;
        emit AgentRevoked(agentId);
    }

    /// @notice Governor reviews a quarantined agent and lifts the freeze. The streak
    /// resets; caps are unchanged unless the governor also lowers them.
    function liftQuarantine(bytes32 agentId) external onlyGovernor {
        require(agents[agentId].exists, "no agent");
        agents[agentId].quarantinedUntil = 0;
        agents[agentId].blockedStreak = 0;
        emit QuarantineLifted(agentId);
    }

    // ------------------------------------------------------------------ spend path

    /// @notice Propose and settle a spend in one call. Returns (true, None) and moves
    /// tokens only if every deterministic check passes; otherwise returns
    /// (false, reason) and records the refusal. Never reverts on a policy refusal,
    /// so blocked attempts stay on-chain as evidence.
    function requestSpend(SpendIntent calldata intent, bytes calldata signature)
        external
        nonReentrant
        returns (bool approved, Reason reason)
    {
        (Reason r, bytes32 intentHash, bool sigValid) = _validate(intent, signature);
        if (r != Reason.None) {
            return (false, _block(intent, intentHash, r, sigValid));
        }
        usedIntents[intentHash] = true;
        uint256 epoch = currentEpoch();
        Agent storage a = agents[intent.agentId];
        agentSpent[intent.agentId][epoch] += intent.amount;
        agentCount[intent.agentId][epoch] += 1;
        categorySpent[intent.category][epoch] += intent.amount;
        recipientSpent[intent.recipient][epoch] += intent.amount;
        fleetSpent[epoch] += intent.amount;
        a.blockedStreak = 0;

        bytes32 receiptHash = keccak256(abi.encode(intentHash, a.policyHash, epoch, block.timestamp));
        require(token.transfer(intent.recipient, intent.amount), "transfer failed");
        emit SpendApproved(intent.agentId, intent.recipient, intent.amount, intent.category, receiptHash, intentHash);
        return (true, Reason.None);
    }

    /// @notice Reserve budget for a multi-step task. The reservation counts against
    /// every cap immediately, so parallel intents cannot race past the same budget.
    function reserve(SpendIntent calldata intent, bytes calldata signature)
        external
        nonReentrant
        returns (bool ok, bytes32 reservationId, Reason reason)
    {
        (Reason r, bytes32 intentHash, bool sigValid) = _validate(intent, signature);
        if (r != Reason.None) {
            return (false, bytes32(0), _block(intent, intentHash, r, sigValid));
        }
        usedIntents[intentHash] = true;
        reservationId = _createReservation(intent, intentHash);
        return (true, reservationId, Reason.None);
    }

    function _createReservation(SpendIntent calldata intent, bytes32 intentHash) internal returns (bytes32 reservationId) {
        uint256 epoch = currentEpoch();
        agentReserved[intent.agentId][epoch] += intent.amount;
        agentCount[intent.agentId][epoch] += 1;
        categoryReserved[intent.category][epoch] += intent.amount;
        recipientReserved[intent.recipient][epoch] += intent.amount;
        fleetReserved[epoch] += intent.amount;
        totalReserved += intent.amount;
        agents[intent.agentId].blockedStreak = 0;

        reservationId = keccak256(abi.encode(intentHash, reservationNonce++));
        reservations[reservationId] = Reservation({
            agentId: intent.agentId,
            recipient: intent.recipient,
            amount: intent.amount,
            category: intent.category,
            epoch: epoch,
            expiry: intent.expiry,
            state: ReservationState.Reserved,
            policyVersion: intent.policyVersion
        });
        emit SpendReserved(reservationId, intent.agentId, intent.recipient, intent.amount, intent.category, intent.expiry);
    }

    /// @notice Settle a live reservation. Budget was already counted at reserve time;
    /// settlement moves it from reserved to spent in the reservation's epoch.
    function settle(bytes32 reservationId) external nonReentrant returns (bool ok, Reason reason) {
        Reservation storage r = reservations[reservationId];
        require(r.state == ReservationState.Reserved, "not reserved");
        if (block.timestamp > r.expiry) {
            _releaseReservation(reservationId, ReservationState.Expired);
            emit ReservationExpired(reservationId);
            return (false, Reason.Expired);
        }
        Agent storage a = agents[r.agentId];
        if (a.revoked) {
            _releaseReservation(reservationId, ReservationState.Released);
            emit SpendBlocked(r.agentId, r.recipient, r.amount, r.category, Reason.AgentRevoked, reservationId);
            return (false, Reason.AgentRevoked);
        }
        uint256 epoch = r.epoch;
        agentReserved[r.agentId][epoch] -= r.amount;
        agentSpent[r.agentId][epoch] += r.amount;
        categoryReserved[r.category][epoch] -= r.amount;
        categorySpent[r.category][epoch] += r.amount;
        recipientReserved[r.recipient][epoch] -= r.amount;
        recipientSpent[r.recipient][epoch] += r.amount;
        fleetReserved[epoch] -= r.amount;
        fleetSpent[epoch] += r.amount;
        totalReserved -= r.amount;
        r.state = ReservationState.Settled;

        bytes32 receiptHash = keccak256(abi.encode(reservationId, a.policyHash, epoch, block.timestamp));
        require(token.transfer(r.recipient, r.amount), "transfer failed");
        emit ReservationSettled(reservationId, receiptHash);
        emit SpendApproved(r.agentId, r.recipient, r.amount, r.category, receiptHash, reservationId);
        return (true, Reason.None);
    }

    /// @notice Release a reservation without spending. Velocity count is NOT refunded,
    /// so reserve/release cycling cannot be used to bypass the velocity cap.
    function release(bytes32 reservationId) external nonReentrant {
        Reservation storage r = reservations[reservationId];
        require(r.state == ReservationState.Reserved, "not reserved");
        require(msg.sender == governor || msg.sender == agents[r.agentId].wallet, "not authorized");
        _releaseReservation(reservationId, ReservationState.Released);
        emit ReservationReleased(reservationId);
    }

    /// @notice Anyone can expire a stale reservation, freeing its budget.
    function expire(bytes32 reservationId) external nonReentrant {
        Reservation storage r = reservations[reservationId];
        require(r.state == ReservationState.Reserved, "not reserved");
        require(block.timestamp > r.expiry, "not expired");
        _releaseReservation(reservationId, ReservationState.Expired);
        emit ReservationExpired(reservationId);
    }

    function _releaseReservation(bytes32 reservationId, ReservationState endState) internal {
        Reservation storage r = reservations[reservationId];
        uint256 epoch = r.epoch;
        agentReserved[r.agentId][epoch] -= r.amount;
        categoryReserved[r.category][epoch] -= r.amount;
        recipientReserved[r.recipient][epoch] -= r.amount;
        fleetReserved[epoch] -= r.amount;
        totalReserved -= r.amount;
        r.state = endState;
    }

    // ------------------------------------------------------------------ validation

    function _validate(SpendIntent calldata intent, bytes calldata signature)
        internal
        view
        returns (Reason reason, bytes32 intentHash, bool sigValid)
    {
        intentHash = hashIntent(intent);
        Agent storage a = agents[intent.agentId];
        if (!a.exists) return (Reason.AgentInactive, intentHash, false);

        address signer = _recover(intentHash, signature);
        if (signer == address(0) || signer != a.wallet) {
            return (Reason.BadSignature, intentHash, false);
        }
        sigValid = true;

        if (usedIntents[intentHash]) return (Reason.Replay, intentHash, true);
        if (intent.amount == 0) return (Reason.ZeroAmount, intentHash, true);
        if (block.timestamp > intent.expiry) return (Reason.Expired, intentHash, true);
        if (intent.policyVersion != a.policyVersion) return (Reason.PolicyVersionMismatch, intentHash, true);
        if (a.revoked) return (Reason.AgentRevoked, intentHash, true);
        if (!a.active) return (Reason.AgentInactive, intentHash, true);
        if (block.timestamp < a.quarantinedUntil) return (Reason.Quarantined, intentHash, true);

        Recipient storage rec = recipients[intent.recipient];
        if (!rec.allowed) return (Reason.RecipientNotAllowed, intentHash, true);

        Category storage cat = categories[intent.category];
        if (!cat.exists || !cat.active) return (Reason.CategoryInactive, intentHash, true);
        if (!agentCategoryAllowed[intent.agentId][intent.category]) {
            return (Reason.CategoryNotAllowed, intentHash, true);
        }

        if (intent.amount > a.perTxCap) return (Reason.PerTxCap, intentHash, true);

        uint256 epoch = currentEpoch();
        if (agentCount[intent.agentId][epoch] >= a.velocityCap) return (Reason.VelocityCap, intentHash, true);
        if (agentSpent[intent.agentId][epoch] + agentReserved[intent.agentId][epoch] + intent.amount > a.epochCap) {
            return (Reason.AgentEpochCap, intentHash, true);
        }
        if (categorySpent[intent.category][epoch] + categoryReserved[intent.category][epoch] + intent.amount > cat.epochCap) {
            return (Reason.CategoryCap, intentHash, true);
        }
        if (recipientSpent[intent.recipient][epoch] + recipientReserved[intent.recipient][epoch] + intent.amount > rec.epochCap) {
            return (Reason.RecipientCap, intentHash, true);
        }
        if (fleetSpent[epoch] + fleetReserved[epoch] + intent.amount > fleetEpochCap) {
            return (Reason.FleetCap, intentHash, true);
        }
        // Treasury must cover this spend without eating funds backing live reservations.
        if (token.balanceOf(address(this)) < totalReserved + intent.amount) {
            return (Reason.InsufficientTreasury, intentHash, true);
        }
        return (Reason.None, intentHash, true);
    }

    function _block(SpendIntent calldata intent, bytes32 intentHash, Reason reason, bool sigValid)
        internal
        returns (Reason)
    {
        if (sigValid) {
            // Consume the intent so a blocked intent cannot be replayed later.
            usedIntents[intentHash] = true;
            Agent storage a = agents[intent.agentId];
            if (a.exists && reason != Reason.Quarantined) {
                a.blockedStreak += 1;
                if (a.blockedStreak >= blockedThreshold && block.timestamp >= a.quarantinedUntil) {
                    a.quarantinedUntil = block.timestamp + quarantineCooldown;
                    emit AgentQuarantined(intent.agentId, a.quarantinedUntil, a.blockedStreak);
                }
            }
        }
        emit SpendBlocked(intent.agentId, intent.recipient, intent.amount, intent.category, reason, intentHash);
        return reason;
    }

    // ------------------------------------------------------------------ hashing / views

    function hashIntent(SpendIntent calldata intent) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                INTENT_TYPEHASH,
                intent.agentId,
                intent.recipient,
                intent.amount,
                intent.category,
                intent.purposeHash,
                intent.nonce,
                intent.expiry,
                intent.policyVersion
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash));
    }

    function _recover(bytes32 digest, bytes calldata signature) internal pure returns (address) {
        if (signature.length != 65) return address(0);
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (v < 27) v += 27;
        if (v != 27 && v != 28) return address(0);
        // reject malleable signatures (s in upper half of curve order)
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) {
            return address(0);
        }
        return ecrecover(digest, v, r, s);
    }

    function _policyHash(bytes32 agentId, Agent storage a) internal view returns (bytes32) {
        return keccak256(abi.encode(agentId, a.wallet, a.perTxCap, a.epochCap, a.velocityCap, a.policyVersion));
    }

    function currentEpoch() public view returns (uint256) {
        return block.timestamp / windowSeconds;
    }

    function isQuarantined(bytes32 agentId) public view returns (bool) {
        return block.timestamp < agents[agentId].quarantinedUntil;
    }

    function agentUsage(bytes32 agentId, uint256 epoch)
        external
        view
        returns (uint256 spent, uint256 reserved, uint256 count)
    {
        return (agentSpent[agentId][epoch], agentReserved[agentId][epoch], agentCount[agentId][epoch]);
    }

    function categoryUsage(bytes32 category, uint256 epoch) external view returns (uint256 spent, uint256 reserved) {
        return (categorySpent[category][epoch], categoryReserved[category][epoch]);
    }

    function recipientUsage(address recipient, uint256 epoch) external view returns (uint256 spent, uint256 reserved) {
        return (recipientSpent[recipient][epoch], recipientReserved[recipient][epoch]);
    }

    function fleetUsage(uint256 epoch) external view returns (uint256 spent, uint256 reserved) {
        return (fleetSpent[epoch], fleetReserved[epoch]);
    }
}
