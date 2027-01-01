use anchor_lang::prelude::*;

#[event]
pub struct DepositEvent {
    pub vault: Pubkey,
    pub user: Pubkey,
    pub assets: u64,
    pub shares: u64,
    pub total_assets: u64,
}

#[event]
pub struct WithdrawEvent {
    pub vault: Pubkey,
    pub user: Pubkey,
    pub assets: u64,
    pub shares: u64,
    pub total_assets: u64,
}

#[event]
pub struct InvestEvent {
    pub vault: Pubkey,
    pub admin: Pubkey,
    pub assets: u64,
    pub invested: bool,
}

#[event]
pub struct PauseEvent {
    pub vault: Pubkey,
    pub guardian: Pubkey,
    pub paused: bool,
}

#[event]
pub struct UnpauseEvent {
    pub vault: Pubkey,
    pub actor: Pubkey,
}

#[event]
pub struct RebalanceEvent {
    pub vault: Pubkey,
    pub caller: Pubkey,
    /// 0 = Invest, 1 = Divest. Matches `RebalanceDirection`.
    pub direction: u8,
    pub amount: u64,
    pub window_moved: u64,
    pub total_assets: u64,
}

#[event]
pub struct InitializeEvent {
    pub vault: Pubkey,
    pub admin: Pubkey,
    pub guardian: Pubkey,
    pub deposit_cap: u64,
}

#[event]
pub struct ProposalEvent {
    pub vault: Pubkey,
    pub action: u8,
    pub eta: i64,
    pub pubkey_value: Pubkey,
    pub u64_a: u64,
    pub u64_b: u64,
    pub cancelled: bool,
}

#[event]
pub struct ConfigEvent {
    pub vault: Pubkey,
    pub actor: Pubkey,
    pub action: u8,
    pub pubkey_value: Pubkey,
    pub u64_value: u64,
}

#[event]
pub struct KeeperEvent {
    pub vault: Pubkey,
    pub actor: Pubkey,
    pub keeper: Pubkey,
}

/// Devnet rehearsal only. The mainnet binary does not include this event.
#[cfg(feature = "devnet")]
#[event]
pub struct DevnetRebalanceLimitsEvent {
    pub vault: Pubkey,
    pub actor: Pubkey,
    pub max_per_call: u64,
    pub min_idle_buffer: u64,
}
