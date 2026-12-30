use anchor_lang::prelude::*;

/// Local program id for tests and `declare_id!`. The real id is chosen at
/// deploy time after Kevin's go-ahead. This keypair is generated locally and
/// is never committed.
pub const VAULT_SEED: &[u8] = b"vault";
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const SHARE_MINT_SEED: &[u8] = b"share-mint";
pub const VAULT_USDC_SEED: &[u8] = b"vault-usdc";
pub const VAULT_CTOKEN_SEED: &[u8] = b"vault-ctoken";

pub const USDC_DECIMALS: u8 = 6;

/// OpenZeppelin ERC-4626 virtual offset. Virtual shares = 10^offset.
/// Combined with 1 virtual asset this blocks the first-depositor inflation
/// attack without copying Kamino kVault's 1:1 first-deposit ratio.
pub const VIRTUAL_OFFSET: u32 = 3;
/// OpenZeppelin share decimals: asset decimals plus the virtual offset.
pub const SHARE_DECIMALS: u8 = USDC_DECIMALS + VIRTUAL_OFFSET as u8;
/// Minimum first deposit, in USDC units. Later deposits may be smaller.
pub const MIN_FIRST_DEPOSIT: u64 = 1_000_000;
/// Idle USDC the vault keeps at initialize, before any limits proposal.
pub const DEFAULT_MIN_IDLE_BUFFER: u64 = 1_000_000;
pub const VIRTUAL_SHARES: u64 = 1_000;
pub const VIRTUAL_ASSETS: u64 = 1;

/// Pinned Kamino Lend accounts. Mainnet is the default. The devnet feature
/// loads market, reserve, mint, and Scope prices from the setup config.
#[cfg(not(feature = "devnet"))]
pub const KLEND_PROGRAM_ID: Pubkey = pubkey!("KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD");
#[cfg(not(feature = "devnet"))]
pub const KAMINO_MAIN_MARKET: Pubkey = pubkey!("7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF");
#[cfg(not(feature = "devnet"))]
pub const KAMINO_USDC_RESERVE: Pubkey = pubkey!("D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59");
#[cfg(not(feature = "devnet"))]
pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
#[cfg(not(feature = "devnet"))]
pub const SCOPE_PROGRAM_ID: Pubkey = pubkey!("HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ");
#[cfg(not(feature = "devnet"))]
pub const SCOPE_PRICES: Pubkey = pubkey!("3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH");
/// Live main-market USDC reserve accounts. This reserve predates the current
/// klend-interface PDA seeds, so the vault pins the addresses stored on the
/// reserve and still checks the lending-market authority PDA.
#[cfg(not(feature = "devnet"))]
pub const KAMINO_MARKET_AUTHORITY: Pubkey = pubkey!("9DrvZvyWh1HuAoZxvYWMvkf2XCzryCpGgHqrMjyDWpmo");
#[cfg(not(feature = "devnet"))]
pub const USDC_LIQUIDITY_SUPPLY: Pubkey = pubkey!("Bgq7trRgVMeq33yt235zM2onQ4bRDBsY5EWiTetF4qw6");
#[cfg(not(feature = "devnet"))]
pub const USDC_COLLATERAL_MINT: Pubkey = pubkey!("B8V6WVjPxW1UGwVDfxH2d2r8SyT4cqn7dQRK6XneVa7D");
#[cfg(not(feature = "devnet"))]
pub const FARMS_PROGRAM_ID: Pubkey = pubkey!("FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr");
#[cfg(feature = "devnet")]
include!(concat!(env!("OUT_DIR"), "/devnet_pins.rs"));

/// Kamino scaled-fraction bit width (`_sf` fields).
pub const FRACTION_BITS: u32 = 60;

/// Shared keeper/admin rebalance cap: 25% of total assets per window.
pub const REBALANCE_CAP_BPS: u64 = 2_500;
pub const BPS_DENOMINATOR: u64 = 10_000;
pub const REBALANCE_WINDOW_SECS: i64 = 24 * 60 * 60;
pub const REBALANCE_COOLDOWN_SECS: i64 = 60 * 60;

pub const PROPOSAL_SEED: &[u8] = b"proposal";
/// Default delay for keeper, guardian, rebalance-limit, and unpause changes.
pub const CONFIG_DELAY_SECS: i64 = 72 * 60 * 60;
/// Delay for opening or increasing deposits, matching the EVM 48h rule.
pub const DEPOSIT_DELAY_SECS: i64 = 48 * 60 * 60;

pub const ACTION_SET_KEEPER: u8 = 0;
pub const ACTION_SET_GUARDIAN: u8 = 1;
pub const ACTION_INCREASE_DEPOSIT_CAP: u8 = 2;
pub const ACTION_SET_REBALANCE_LIMITS: u8 = 3;
pub const ACTION_UNPAUSE: u8 = 4;
pub const ACTION_SET_ADMIN: u8 = 5;
/// Scope prices older than this many seconds are rejected.
pub const SCOPE_MAX_AGE_SECS: i64 = 180;

pub const BPF_LOADER_UPGRADEABLE: Pubkey = pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
/// Squads v4 program. Vault PDAs are derived from this program.
pub const SQUADS_PROGRAM_ID: Pubkey = pubkey!("SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf");
/// Dead shares minted at initialize so share supply is never zero.
pub const DEAD_SHARES: u64 = 1_000;
pub const DEAD_SHARES_SEED: &[u8] = b"dead-shares";
