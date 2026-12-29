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
pub struct KeeperEvent {
    pub vault: Pubkey,
    pub actor: Pubkey,
    pub keeper: Pubkey,
}
