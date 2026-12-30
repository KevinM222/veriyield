use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, MintTo, Token, TokenAccount};

use crate::constants::*;
use crate::errors::VaultError;
use crate::state::Vault;

fn upgrade_authority(program: &AccountInfo, program_data: &AccountInfo) -> Result<Pubkey> {
    require_keys_eq!(*program.owner, BPF_LOADER_UPGRADEABLE, VaultError::UnauthorizedInitializer);
    require_keys_eq!(
        *program_data.owner,
        BPF_LOADER_UPGRADEABLE,
        VaultError::UnauthorizedInitializer
    );
    let program_bytes = program.try_borrow_data()?;
    require!(program_bytes.len() >= 36, VaultError::UnauthorizedInitializer);
    require!(
        u32::from_le_bytes(program_bytes[0..4].try_into().unwrap()) == 2,
        VaultError::UnauthorizedInitializer
    );
    let expected_program_data = Pubkey::try_from(&program_bytes[4..36]).unwrap();
    require_keys_eq!(
        program_data.key(),
        expected_program_data,
        VaultError::UnauthorizedInitializer
    );
    let data = program_data.try_borrow_data()?;
    require!(data.len() >= 45, VaultError::UnauthorizedInitializer);
    require!(
        u32::from_le_bytes(data[0..4].try_into().unwrap()) == 3,
        VaultError::UnauthorizedInitializer
    );
    require!(data[12] == 1, VaultError::UnauthorizedInitializer);
    Ok(Pubkey::try_from(&data[13..45]).unwrap())
}

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(mut)]
    pub upgrade_authority: Signer<'info>,

    /// CHECK: stored as vault admin. Must be the Squads v4 vault PDA unless the test feature is on.
    pub admin: UncheckedAccount<'info>,

    /// CHECK: Squads multisig whose vault PDA must equal `admin`.
    pub admin_multisig: UncheckedAccount<'info>,

    /// CHECK: stored as the guardian; later PRs may require a Squads member.
    pub guardian: UncheckedAccount<'info>,

    /// CHECK: this program's upgradeable loader account.
    #[account(address = crate::ID)]
    pub program: UncheckedAccount<'info>,

    /// CHECK: program data account that stores the upgrade authority.
    pub program_data: UncheckedAccount<'info>,

    #[account(address = USDC_MINT @ VaultError::InvalidMint)]
    pub usdc_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = upgrade_authority,
        space = 8 + Vault::INIT_SPACE,
        seeds = [VAULT_SEED, usdc_mint.key().as_ref()],
        bump
    )]
    pub vault: Account<'info, Vault>,

    /// CHECK: PDA that owns vault token accounts and the share mint.
    #[account(
        seeds = [AUTHORITY_SEED, usdc_mint.key().as_ref()],
        bump
    )]
    pub vault_authority: UncheckedAccount<'info>,

    #[account(
        init,
        payer = upgrade_authority,
        seeds = [SHARE_MINT_SEED, usdc_mint.key().as_ref()],
        bump,
        mint::decimals = SHARE_DECIMALS,
        mint::authority = vault_authority,
        mint::token_program = token_program
    )]
    pub share_mint: Account<'info, Mint>,

    #[account(
        init,
        payer = upgrade_authority,
        seeds = [VAULT_USDC_SEED, usdc_mint.key().as_ref()],
        bump,
        token::mint = usdc_mint,
        token::authority = vault_authority,
        token::token_program = token_program
    )]
    pub vault_usdc: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = upgrade_authority,
        seeds = [DEAD_SHARES_SEED, usdc_mint.key().as_ref()],
        bump,
        token::mint = share_mint,
        token::authority = vault_authority,
        token::token_program = token_program
    )]
    pub dead_shares: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

pub fn initialize_vault(
    ctx: Context<InitializeVault>,
    kamino_market: Pubkey,
    kamino_reserve: Pubkey,
    deposit_cap: u64,
) -> Result<()> {
    require_keys_eq!(kamino_market, KAMINO_MAIN_MARKET, VaultError::InvalidMarket);
    require_keys_eq!(
        kamino_reserve,
        KAMINO_USDC_RESERVE,
        VaultError::InvalidReserve
    );
    require!(deposit_cap > 0, VaultError::InvalidDepositCap);
    require!(
        ctx.accounts.admin.key() != Pubkey::default(),
        VaultError::InvalidAdmin
    );
    #[cfg(not(feature = "insecure-test-admin"))]
    {
        require_keys_eq!(
            *ctx.accounts.admin_multisig.owner,
            SQUADS_PROGRAM_ID,
            VaultError::InvalidAdmin
        );
        let (expected, _) = Pubkey::find_program_address(
            &[
                b"multisig",
                ctx.accounts.admin_multisig.key().as_ref(),
                b"vault",
                &[0u8],
            ],
            &SQUADS_PROGRAM_ID,
        );
        require_keys_eq!(ctx.accounts.admin.key(), expected, VaultError::InvalidAdmin);
    }
    require!(
        ctx.accounts.guardian.key() != Pubkey::default(),
        VaultError::InvalidGuardian
    );
    let authority = upgrade_authority(
        &ctx.accounts.program.to_account_info(),
        &ctx.accounts.program_data.to_account_info(),
    )?;
    require_keys_eq!(
        authority,
        ctx.accounts.upgrade_authority.key(),
        VaultError::UnauthorizedInitializer
    );
    require!(
        ctx.accounts.share_mint.freeze_authority.is_none(),
        VaultError::InvalidShareMint
    );

    let vault = &mut ctx.accounts.vault;
    vault.admin = ctx.accounts.admin.key();
    vault.guardian = ctx.accounts.guardian.key();
    vault.usdc_mint = ctx.accounts.usdc_mint.key();
    vault.share_mint = ctx.accounts.share_mint.key();
    vault.kamino_market = kamino_market;
    vault.kamino_reserve = kamino_reserve;
    vault.deposit_cap = deposit_cap;
    vault.paused = false;
    vault.bump = ctx.bumps.vault;
    vault.authority_bump = ctx.bumps.vault_authority;
    vault.share_mint_bump = ctx.bumps.share_mint;
    vault.vault_usdc_bump = ctx.bumps.vault_usdc;
    vault.vault_ctoken_bump = 0;
    vault.keeper = Pubkey::default();
    vault.rebalance_max_per_call = 0;
    vault.min_idle_buffer = DEFAULT_MIN_IDLE_BUFFER;
    vault.window_start_ts = 0;
    vault.window_moved = 0;
    vault.last_rebalance_ts = 0;
    vault.config_delay_secs = CONFIG_DELAY_SECS;
    vault.deposit_delay_secs = DEPOSIT_DELAY_SECS;
    vault.window_tvl_snapshot = 0;
    vault.last_observed_tvl = 0;
    vault.accounted_assets = 0;
    vault.last_kamino_value = 0;
    vault.last_ctoken_amount = 0;
    let mint_key = ctx.accounts.usdc_mint.key();
    let seeds: &[&[u8]] = &[
        AUTHORITY_SEED,
        mint_key.as_ref(),
        &[vault.authority_bump],
    ];
    token::mint_to(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            MintTo {
                mint: ctx.accounts.share_mint.to_account_info(),
                to: ctx.accounts.dead_shares.to_account_info(),
                authority: ctx.accounts.vault_authority.to_account_info(),
            },
            &[seeds],
        ),
        DEAD_SHARES,
    )?;
    emit!(crate::events::InitializeEvent {
        vault: vault.key(),
        admin: vault.admin,
        guardian: vault.guardian,
        deposit_cap,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct InitVaultCtoken<'info> {
    #[account(mut, address = vault.admin @ VaultError::UnauthorizedAdmin)]
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [VAULT_SEED, vault.usdc_mint.as_ref()],
        bump = vault.bump,
        has_one = admin
    )]
    pub vault: Account<'info, Vault>,

    /// CHECK: PDA authority.
    #[account(
        seeds = [AUTHORITY_SEED, vault.usdc_mint.as_ref()],
        bump = vault.authority_bump
    )]
    pub vault_authority: UncheckedAccount<'info>,

    #[account(
        address = vault.kamino_reserve @ VaultError::InvalidReserve,
        owner = KLEND_PROGRAM_ID @ VaultError::InvalidReserve
    )]
    /// CHECK: pinned reserve; owner and mint are validated.
    pub reserve: UncheckedAccount<'info>,

    #[account(
        init,
        payer = admin,
        seeds = [VAULT_CTOKEN_SEED, vault.usdc_mint.as_ref()],
        bump,
        token::mint = collateral_mint,
        token::authority = vault_authority,
        token::token_program = token_program
    )]
    pub vault_ctoken: Account<'info, TokenAccount>,

    pub collateral_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn init_vault_ctoken(ctx: Context<InitVaultCtoken>) -> Result<()> {
    require_keys_eq!(
        ctx.accounts.collateral_mint.key(),
        USDC_COLLATERAL_MINT,
        VaultError::InvalidKaminoAccount
    );
    let data = ctx.accounts.reserve.try_borrow_data()?;
    let reserve = klend_interface::state::from_account_data::<klend_interface::state::Reserve>(&data)
        .map_err(|_| VaultError::InvalidReserve)?;
    require_keys_eq!(
        reserve.collateral.mint_pubkey,
        USDC_COLLATERAL_MINT,
        VaultError::InvalidKaminoAccount
    );
    require_keys_eq!(
        reserve.liquidity.supply_vault,
        USDC_LIQUIDITY_SUPPLY,
        VaultError::InvalidKaminoAccount
    );
    require_keys_eq!(
        reserve.config.token_info.scope_configuration.price_feed,
        SCOPE_PRICES,
        VaultError::InvalidScopePrices
    );
    ctx.accounts.vault.vault_ctoken_bump = ctx.bumps.vault_ctoken;
    Ok(())
}
