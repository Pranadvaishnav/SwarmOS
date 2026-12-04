// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title SwarmOS bounded job settlement
/// @notice A funder escrows a budget for a job; the coordinator can pay recipients
/// out of that budget (each receiptId once, never beyond budget) and finalize to
/// refund the remainder. The coordinator is trusted/centralized: it cannot take
/// funds for itself beyond paying addresses it chooses within the funder's budget.
contract SwarmSettlement {
    struct Job {
        address funder;
        uint256 budget;
        uint256 spent;
        bool open;
        bool exists;
    }

    IERC20Min public immutable token;
    address public owner;
    address public coordinator;

    mapping(bytes32 => Job) private jobs;
    mapping(bytes32 => bool) public receiptUsed;

    event JobOpened(bytes32 indexed jobId, address indexed funder, uint256 budget);
    event Paid(bytes32 indexed jobId, bytes32 indexed receiptId, address indexed recipient, uint256 amount);
    event JobFinalized(bytes32 indexed jobId, address indexed funder, uint256 spent, uint256 refunded);
    event CoordinatorChanged(address indexed coordinator);

    modifier onlyOwner() { require(msg.sender == owner, "not owner"); _; }
    modifier onlyCoordinator() { require(msg.sender == coordinator, "not coordinator"); _; }

    constructor(address _token) {
        require(_token != address(0), "zero token");
        token = IERC20Min(_token);
        owner = msg.sender;
    }

    function setCoordinator(address c) external onlyOwner {
        require(c != address(0), "zero coordinator");
        coordinator = c;
        emit CoordinatorChanged(c);
    }

    /// @dev Funder must have approved this contract for `budget` beforehand.
    function openJob(bytes32 jobId, address funder, uint256 budget) external onlyCoordinator {
        require(!jobs[jobId].exists, "job exists");
        require(funder != address(0), "zero funder");
        require(budget > 0, "zero budget");
        jobs[jobId] = Job(funder, budget, 0, true, true);
        require(token.transferFrom(funder, address(this), budget), "pull failed");
        emit JobOpened(jobId, funder, budget);
    }

    function payout(bytes32 jobId, bytes32 receiptId, address recipient, uint256 amount) external onlyCoordinator {
        Job storage j = jobs[jobId];
        require(j.open, "job not open");
        require(!receiptUsed[receiptId], "receipt used");
        require(recipient != address(0), "zero recipient");
        require(amount > 0, "zero amount");
        require(j.spent + amount <= j.budget, "over budget");
        receiptUsed[receiptId] = true;
        j.spent += amount;
        require(token.transfer(recipient, amount), "transfer failed");
        emit Paid(jobId, receiptId, recipient, amount);
    }

    function finalizeJob(bytes32 jobId) external onlyCoordinator {
        Job storage j = jobs[jobId];
        require(j.open, "job not open");
        j.open = false;
        uint256 remainder = j.budget - j.spent;
        if (remainder > 0) require(token.transfer(j.funder, remainder), "refund failed");
        emit JobFinalized(jobId, j.funder, j.spent, remainder);
    }

    function getJob(bytes32 jobId) external view returns (address funder, uint256 budget, uint256 spent, bool open, bool exists) {
        Job storage j = jobs[jobId];
        return (j.funder, j.budget, j.spent, j.open, j.exists);
    }

    function remaining(bytes32 jobId) external view returns (uint256) {
        Job storage j = jobs[jobId];
        return j.budget - j.spent;
    }
}
