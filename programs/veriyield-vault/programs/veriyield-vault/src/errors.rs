use anchor_lang::prelude::*;

#[error_code]
#[derive(PartialEq, Eq)]
pub enum VaultError {
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Deposit would exceed the vault deposit cap")]
    DepositCapExceeded,
    #[msg("Share amount is outside the slippage bound")]
    SlippageExceeded,
    #[msg("Assets returned are below min_assets_out")]
    AssetsSlippageExceeded,
    #[msg("Vault is paused")]
    VaultPaused,
    #[msg("Only the vault admin may call this instruction")]
    UnauthorizedAdmin,
    #[msg("Only the vault guardian or admin may pause")]
    UnauthorizedGuardian,
    #[msg("USDC mint does not match the pinned mint")]
    InvalidMint,
    #[msg("Kamino reserve does not match the pinned reserve")]
    InvalidReserve,
    #[msg("Kamino lending market does not match the pinned market")]
    InvalidMarket,
    #[msg("Kamino program id is not the pinned klend program")]
    InvalidKlendProgram,
    #[msg("Kamino account failed PDA or reserve-field validation")]
    InvalidKaminoAccount,
    #[msg("Scope prices account does not match the reserve configuration")]
    InvalidScopePrices,
    #[msg("Share mint is not the vault share mint")]
    InvalidShareMint,
    #[msg("Token account owner or mint is invalid")]
    InvalidTokenAccount,
    #[msg("Withdrawal destination must be owned by the withdrawing user")]
    InvalidWithdrawDestination,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Insufficient vault shares")]
    InsufficientShares,
    #[msg("Kamino reserve does not have enough liquidity for this withdrawal")]
    KaminoLiquidityShortfall,
    #[msg("Vault does not have enough assets to honor this withdrawal")]
    InsufficientVaultAssets,
    #[msg("Deposit cap must be greater than zero")]
    InvalidDepositCap,
    #[msg("Guardian cannot be the default pubkey")]
    InvalidGuardian,
    #[msg("Only the keeper or admin may rebalance")]
    UnauthorizedKeeper,
    #[msg("Rebalance exceeds the 25 percent 24 hour cap")]
    RebalanceCapExceeded,
    #[msg("Rebalance cooldown has not elapsed")]
    RebalanceCooldown,
    #[msg("Rebalance exceeds the per-call maximum")]
    RebalanceMaxExceeded,
    #[msg("Invest would breach the idle USDC buffer")]
    IdleBufferBreached,
    #[msg("Rebalance maximum must be greater than zero")]
    InvalidRebalanceMax,
    #[msg("Keeper cannot be the default pubkey")]
    InvalidKeeper,
    #[msg("Timelock delay has not elapsed")]
    TimelockNotElapsed,
    #[msg("Proposal does not match this vault action")]
    InvalidProposal,
    #[msg("Deposit cap increases must go through the timelock")]
    DepositCapIncreaseRequiresTimelock,
    #[msg("Deposit cap decrease must be lower than the current cap")]
    DepositCapNotLower,
    #[msg("Only the program upgrade authority may initialize the vault")]
    UnauthorizedInitializer,
    #[msg("Admin must be the Squads vault PDA")]
    InvalidAdmin,
    #[msg("Deposit would mint zero shares")]
    ZeroShares,
    #[msg("First deposit is below the minimum")]
    FirstDepositTooSmall,
    #[msg("Idle buffer must be greater than zero")]
    InvalidIdleBuffer,
    #[msg("Scope prices are stale")]
    StaleScopePrices,
    #[msg("Scope prices account is invalid")]
    InvalidScopeAccount,
}
