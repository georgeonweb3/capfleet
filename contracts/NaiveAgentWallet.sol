// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Like {
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

/// @title NaiveAgentWallet — the prompt-only baseline used in the CapFleet attack eval.
/// @notice This wallet represents the common "guard" pattern where the spending cap lives
/// only in the agent's system prompt / off-chain instructions. The contract enforces
/// nothing: whoever holds the agent key can move any amount to anyone. CapFleet's
/// attack run fires the identical hostile sequence at this wallet and at CapFleet,
/// so the difference in outcomes is attributable to deterministic enforcement alone.
contract NaiveAgentWallet {
    IERC20Like public immutable token;
    address public owner;
    address public agent;

    event AgentSet(address indexed agent);
    event Spent(address indexed to, uint256 amount);

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    modifier onlyAgent() {
        require(msg.sender == agent, "not agent");
        _;
    }

    constructor(address token_) {
        token = IERC20Like(token_);
        owner = msg.sender;
    }

    function setAgent(address agent_) external onlyOwner {
        agent = agent_;
        emit AgentSet(agent_);
    }

    /// @notice The off-chain "cap" is an instruction to the model. Nothing here checks it.
    function spend(address to, uint256 amount) external onlyAgent returns (bool) {
        require(token.transfer(to, amount), "transfer failed");
        emit Spent(to, amount);
        return true;
    }
}
