use crucible_fuzzer::*;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_signer::Signer;
use std::rc::Rc;
use std::str::FromStr;

crucible_idl_gen::declare_fuzz_program!("idls/veriyield-vault.json");

use veriyield_vault::accounts;
use veriyield_vault::instruction;

const USDC_MINT: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const KLEND: &str = "KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD";
const MARKET: &str = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
const MARKET_AUTH: &str = "9DrvZvyWh1HuAoZxvYWMvkf2XCzryCpGgHqrMjyDWpmo";
const RESERVE: &str = "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59";
const LIQUIDITY: &str = "Bgq7trRgVMeq33yt235zM2onQ4bRDBsY5EWiTetF4qw6";
const COLLATERAL: &str = "B8V6WVjPxW1UGwVDfxH2d2r8SyT4cqn7dQRK6XneVa7D";
const SCOPE_PRICES: &str = "3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH";
const SCOPE_A: &str = "4zh6bmb77qX2CL7t5AJYCqa6YqFafbz3QJNeFvZjLowg";
const SCOPE_B: &str = "6L6vUts9tYqxHVUCEFVc2mzZw6yxMn8C6a44cp5ga7e9";
const SCOPE_PROGRAM: &str = "HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ";
const TOKEN_PROGRAM: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const IX_SYSVAR: &str = "Sysvar1nstructions1111111111111111111111111";
const PROGRAMS: [&str; 3] = [
    KLEND,
    SCOPE_PROGRAM,
    "FarmsPZpWu9i7Kky8tPN37rs2TpmMrAZrC7S7vJa91Hr",
];

fn pk(value: &str) -> Pubkey {
    Pubkey::from_str(value).unwrap()
}

#[derive(Clone)]
struct VeriyieldVault {
    ctx: TestContext,
    program_id: Pubkey,
    admin: Rc<Keypair>,
    guardian: Rc<Keypair>,
    keeper: Rc<Keypair>,
    user: Rc<Keypair>,
    stranger: Rc<Keypair>,
    vault: Pubkey,
    authority: Pubkey,
    share_mint: Pubkey,
    vault_usdc: Pubkey,
    vault_ctoken: Pubkey,
    user_usdc: Pubkey,
    user_shares: Pubkey,
    last_price: u128,
    last_rebalance_ts: i64,
}

fn fixture_root() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/kamino-fork")
}

fn load_fork(ctx: &mut TestContext) {
    let root = fixture_root();
    for program in PROGRAMS {
        let gz = std::fs::read(root.join("programs").join(format!("{program}.so.gz"))).unwrap();
        let mut decoder = flate2::read::GzDecoder::new(gz.as_slice());
        let mut elf = Vec::new();
        std::io::Read::read_to_end(&mut decoder, &mut elf).unwrap();
        let path = std::env::temp_dir().join(format!("{program}.so"));
        std::fs::write(&path, elf).unwrap();
        ctx.add_program(&pk(program), path.to_str().unwrap()).unwrap();
    }
    let accounts: serde_json::Value =
        serde_json::from_slice(&std::fs::read(root.join("accounts.json")).unwrap()).unwrap();
    for (key, account) in accounts.as_object().unwrap() {
        if PROGRAMS.contains(&key.as_str()) || account["executable"].as_bool() == Some(true) {
            continue;
        }
        let data = base64::Engine::decode(
            &base64::engine::general_purpose::STANDARD,
            account["data"].as_str().unwrap_or(""),
        )
        .unwrap();
        ctx.create_account()
            .pubkey(pk(key))
            .lamports(account["lamports"].as_u64().unwrap_or(1_000_000))
            .owner(pk(account["owner"].as_str().unwrap()))
            .data(&data)
            .create()
            .unwrap();
    }
}

fn scope_refresh() -> Instruction {
    Instruction {
        program_id: pk(SCOPE_PROGRAM),
        accounts: vec![
            AccountMeta::new(pk(SCOPE_PRICES), false),
            AccountMeta::new(pk(SCOPE_A), false),
            AccountMeta::new(pk(SCOPE_B), false),
            AccountMeta::new_readonly(pk(IX_SYSVAR), false),
            AccountMeta::new_readonly(pk(SCOPE_PROGRAM), false),
            AccountMeta::new_readonly(pk(SCOPE_PROGRAM), false),
        ],
        data: hex_bytes("53bacf83cbfec682020000000d00c801"),
    }
}

fn hex_bytes(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect()
}

fn token_transfer(source: Pubkey, dest: Pubkey, owner: Pubkey, amount: u64) -> Instruction {
    let mut data = vec![3u8];
    data.extend_from_slice(&amount.to_le_bytes());
    Instruction {
        program_id: pk(TOKEN_PROGRAM),
        accounts: vec![
            AccountMeta::new(source, false),
            AccountMeta::new(dest, false),
            AccountMeta::new_readonly(owner, true),
        ],
        data,
    }
}

impl VeriyieldVault {
    fn user_accounts(&self) -> accounts::Deposit {
        accounts::Deposit {
            user: self.user.pubkey(),
            vault: self.vault,
            vault_authority: self.authority,
            share_mint: self.share_mint,
            vault_usdc: self.vault_usdc,
            vault_ctoken: self.vault_ctoken,
            user_usdc: self.user_usdc,
            user_shares: self.user_shares,
            klend_program: pk(KLEND),
            reserve: pk(RESERVE),
            lending_market: pk(MARKET),
            lending_market_authority: pk(MARKET_AUTH),
            liquidity_supply: pk(LIQUIDITY),
            collateral_mint: pk(COLLATERAL),
            scope_prices: pk(SCOPE_PRICES),
        }
    }

    fn send_user(&mut self, call_withdraw: bool, redeem: bool, amount: u64) -> bool {
        let accounts = self.user_accounts();
        let user = self.user.clone();
        if self
            .ctx
            .raw_call(scope_refresh())
            .signers(&[&*user])
            .add_transaction()
            .is_err()
        {
            return false;
        }
        let builder = self.ctx.program(self.program_id);
        let queued = if redeem {
            builder
                .call(instruction::Redeem {
                    shares: amount,
                    min_assets_out: 0,
                })
                .accounts(accounts::Redeem {
                    user: accounts.user,
                    vault: accounts.vault,
                    vault_authority: accounts.vault_authority,
                    share_mint: accounts.share_mint,
                    vault_usdc: accounts.vault_usdc,
                    vault_ctoken: accounts.vault_ctoken,
                    user_usdc: accounts.user_usdc,
                    user_shares: accounts.user_shares,
                    klend_program: accounts.klend_program,
                    reserve: accounts.reserve,
                    lending_market: accounts.lending_market,
                    lending_market_authority: accounts.lending_market_authority,
                    liquidity_supply: accounts.liquidity_supply,
                    collateral_mint: accounts.collateral_mint,
                    scope_prices: accounts.scope_prices,
                })
                .signers(&[&*user])
                .add_transaction()
        } else if call_withdraw {
            builder
                .call(instruction::Withdraw {
                    assets: amount,
                    max_shares_in: u64::MAX,
                })
                .accounts(accounts::Withdraw {
                    user: accounts.user,
                    vault: accounts.vault,
                    vault_authority: accounts.vault_authority,
                    share_mint: accounts.share_mint,
                    vault_usdc: accounts.vault_usdc,
                    vault_ctoken: accounts.vault_ctoken,
                    user_usdc: accounts.user_usdc,
                    user_shares: accounts.user_shares,
                    klend_program: accounts.klend_program,
                    reserve: accounts.reserve,
                    lending_market: accounts.lending_market,
                    lending_market_authority: accounts.lending_market_authority,
                    liquidity_supply: accounts.liquidity_supply,
                    collateral_mint: accounts.collateral_mint,
                    scope_prices: accounts.scope_prices,
                })
                .signers(&[&*user])
                .add_transaction()
        } else {
            builder
                .call(instruction::Deposit {
                    assets: amount,
                    min_shares_out: 0,
                })
                .accounts(accounts)
                .signers(&[&*user])
                .add_transaction()
        };
        if queued.is_err() {
            return false;
        }
        self.ctx
            .send_batch()
            .ok()
            .flatten()
            .map(|outcome| outcome.is_success())
            .unwrap_or(false)
    }

    fn share_price(&self) -> u128 {
        let supply = self.ctx.token_balance(&self.share_mint) as u128;
        let idle = self.ctx.token_balance(&self.vault_usdc) as u128;
        let ctokens = self.ctx.token_balance(&self.vault_ctoken) as u128;
        let assets = idle + ctokens;
        if supply == 0 {
            return 1_000_000;
        }
        assets.saturating_mul(1_000_000) / supply
    }

    fn warp(&mut self, seconds: i64) {
        let mut clock = self.ctx.svm.get_sysvar::<solana_program::clock::Clock>();
        clock.unix_timestamp = clock.unix_timestamp.saturating_add(seconds);
        clock.slot = clock.slot.saturating_add((seconds.max(0) as u64).saturating_mul(2));
        self.ctx.set_sysvar(&clock);
    }
}

#[fuzz_fixture]
impl VeriyieldVault {
    pub fn setup() -> Self {
        let mut ctx = TestContext::new();
        load_fork(&mut ctx);
        let program_id = veriyield_vault::ID;
        ctx.add_program(
            &program_id,
            "../../programs/veriyield-vault/target/deploy/veriyield_vault.so",
        )
        .unwrap();

        let admin = Rc::new(Keypair::new());
        let guardian = Rc::new(Keypair::new());
        let keeper = Rc::new(Keypair::new());
        let user = Rc::new(Keypair::new());
        let stranger = Rc::new(Keypair::new());
        for key in [&admin, &guardian, &keeper, &user, &stranger] {
            ctx.create_account()
                .pubkey(key.pubkey())
                .lamports(50_000_000_000)
                .owner(solana_pubkey::pubkey!("11111111111111111111111111111111"))
                .create()
                .unwrap();
        }

        let mint = pk(USDC_MINT);
        let vault = Pubkey::find_program_address(&[b"vault", mint.as_ref()], &program_id).0;
        let authority = Pubkey::find_program_address(&[b"authority", mint.as_ref()], &program_id).0;
        let share_mint = Pubkey::find_program_address(&[b"share-mint", mint.as_ref()], &program_id).0;
        let vault_usdc = Pubkey::find_program_address(&[b"vault-usdc", mint.as_ref()], &program_id).0;
        let vault_ctoken =
            Pubkey::find_program_address(&[b"vault-ctoken", mint.as_ref()], &program_id).0;

        ctx.program(program_id)
            .call(instruction::InitializeVault {
                kamino_market: pk(MARKET),
                kamino_reserve: pk(RESERVE),
                deposit_cap: 50_000_000_000,
            })
            .accounts(accounts::InitializeVault {
                admin: admin.pubkey(),
                guardian: guardian.pubkey(),
                vault,
                vault_authority: authority,
                share_mint,
                vault_usdc,
            })
            .signers(&[&*admin])
            .send()
            .unwrap()
            .unwrap();

        ctx.program(program_id)
            .call(instruction::InitVaultCtoken {})
            .accounts(accounts::InitVaultCtoken {
                admin: admin.pubkey(),
                vault,
                vault_authority: authority,
                reserve: pk(RESERVE),
                vault_ctoken,
                collateral_mint: pk(COLLATERAL),
            })
            .signers(&[&*admin])
            .send()
            .unwrap()
            .unwrap();

        let user_usdc = Pubkey::new_unique();
        let user_shares = Pubkey::new_unique();
        ctx.create_token_account()
            .pubkey(user_usdc)
            .mint(mint)
            .token_owner(user.pubkey())
            .amount(20_000_000)
            .create()
            .unwrap();
        ctx.create_token_account()
            .pubkey(user_shares)
            .mint(share_mint)
            .token_owner(user.pubkey())
            .amount(0)
            .create()
            .unwrap();

        let mut fixture = Self {
            ctx,
            program_id,
            admin,
            guardian,
            keeper,
            user,
            stranger,
            vault,
            authority,
            share_mint,
            vault_usdc,
            vault_ctoken,
            user_usdc,
            user_shares,
            last_price: 1_000_000,
            last_rebalance_ts: 0,
        };
        fixture.action_propose_limits();
        fixture.warp(72 * 60 * 60);
        fixture.action_execute(3);
        fixture.action_set_keeper_now();
        fixture.last_price = fixture.share_price();
        fixture
    }

    pub fn action_deposit(&mut self, #[range(1..2_000_000)] amount: u64) {
        let before = self.share_price();
        if self.send_user(false, false, amount) {
            fuzz_assert!(self.share_price() + 1 >= before);
        }
        self.last_price = self.share_price();
    }

    pub fn action_withdraw(&mut self, #[range(1..1_000_000)] amount: u64) {
        let before = self.share_price();
        let paused = self
            .ctx
            .read_anchor_account::<veriyield_vault::state::Vault>(&self.vault)
            .map(|vault| vault.paused)
            .unwrap_or(false);
        let shares = self.ctx.token_balance(&self.user_shares);
        let ok = self.send_user(true, false, amount);
        if paused && shares > 0 && self.ctx.token_balance(&self.vault_usdc) > amount {
            fuzz_assert!(ok);
        }
        if ok {
            fuzz_assert!(self.share_price() + 1 >= before);
        }
        self.last_price = self.share_price();
    }

    pub fn action_redeem(&mut self, #[range(1..1_000_000)] shares: u64) {
        let before = self.share_price();
        if self.send_user(false, true, shares) {
            fuzz_assert!(self.share_price() + 1 >= before);
        }
        self.last_price = self.share_price();
    }

    pub fn action_rebalance(&mut self, #[range(0..2)] direction: u8, #[range(1..500_000)] amount: u64) {
        self.warp(60 * 60);
        let keeper = self.keeper.clone();
        let accounts = self.user_accounts();
        let dir = if direction == 0 {
            veriyield_vault::types::RebalanceDirection::Invest
        } else {
            veriyield_vault::types::RebalanceDirection::Divest
        };
        let _ = self.ctx.raw_call(scope_refresh()).signers(&[&*keeper]).send();
        let outcome = self.ctx.program(self.program_id).call(instruction::KeeperRebalance {
            direction: dir,
            amount,
        }).accounts(accounts::KeeperRebalance {
            caller: keeper.pubkey(),
            vault: accounts.vault,
            vault_authority: accounts.vault_authority,
            vault_usdc: accounts.vault_usdc,
            vault_ctoken: accounts.vault_ctoken,
            klend_program: accounts.klend_program,
            reserve: accounts.reserve,
            lending_market: accounts.lending_market,
            lending_market_authority: accounts.lending_market_authority,
            liquidity_supply: accounts.liquidity_supply,
            collateral_mint: accounts.collateral_mint,
            scope_prices: accounts.scope_prices,
        }).signers(&[&*keeper]).send();
        if outcome.map(|item| item.is_success()).unwrap_or(false) {
            let vault = self.ctx.read_anchor_account::<veriyield_vault::state::Vault>(&self.vault).unwrap();
            let assets = self.ctx.token_balance(&self.vault_usdc) + self.ctx.token_balance(&self.vault_ctoken);
            fuzz_assert!(vault.window_moved <= assets.saturating_mul(2500) / 10_000 + amount);
            if self.last_rebalance_ts != 0 {
                fuzz_assert!(vault.last_rebalance_ts - self.last_rebalance_ts >= 60 * 60);
            }
            self.last_rebalance_ts = vault.last_rebalance_ts;
        }
    }

    pub fn action_pause(&mut self) {
        let guardian = self.guardian.clone();
        let _ = self.ctx.program(self.program_id).call(instruction::Pause {}).accounts(accounts::Pause {
            guardian: guardian.pubkey(),
            vault: self.vault,
        }).signers(&[&*guardian]).send();
    }

    pub fn action_unpause_early(&mut self) {
        self.action_propose(4);
        let admin = self.admin.clone();
        let proposal = Pubkey::find_program_address(&[b"proposal", self.vault.as_ref(), &[4]], &self.program_id).0;
        let outcome = self.ctx.program(self.program_id).call(instruction::ExecuteConfig { action: 4 }).accounts(accounts::ExecuteConfig {
            admin: admin.pubkey(),
            vault: self.vault,
            proposal,
        }).signers(&[&*admin]).send();
        fuzz_assert!(outcome.map(|item| item.is_error()).unwrap_or(true));
    }

    pub fn action_cancel(&mut self, #[range(0..5)] action: u8) {
        let admin = self.admin.clone();
        let proposal = Pubkey::find_program_address(&[b"proposal", self.vault.as_ref(), &[action]], &self.program_id).0;
        let _ = self.ctx.program(self.program_id).call(instruction::CancelConfig { action }).accounts(accounts::CancelConfig {
            admin: admin.pubkey(),
            vault: self.vault,
            proposal,
        }).signers(&[&*admin]).send();
    }

    pub fn action_execute(&mut self, #[range(0..5)] action: u8) {
        let admin = self.admin.clone();
        let proposal = Pubkey::find_program_address(&[b"proposal", self.vault.as_ref(), &[action]], &self.program_id).0;
        let _ = self.ctx.program(self.program_id).call(instruction::ExecuteConfig { action }).accounts(accounts::ExecuteConfig {
            admin: admin.pubkey(),
            vault: self.vault,
            proposal,
        }).signers(&[&*admin]).send();
    }

    pub fn action_propose(&mut self, #[range(0..5)] action: u8) {
        let admin = self.admin.clone();
        let proposal = Pubkey::find_program_address(&[b"proposal", self.vault.as_ref(), &[action]], &self.program_id).0;
        let _ = self.ctx.program(self.program_id).call(instruction::ProposeConfig {
            action,
            pubkey_value: self.keeper.pubkey(),
            u64_a: 60_000_000_000,
            u64_b: 0,
        }).accounts(accounts::ProposeConfig {
            admin: admin.pubkey(),
            vault: self.vault,
            proposal,
        }).signers(&[&*admin]).send();
    }

    pub fn action_donate(&mut self, #[range(1..100_000)] amount: u64) {
        let user = self.user.clone();
        let _ = self.ctx.raw_call(token_transfer(self.user_usdc, self.vault_usdc, user.pubkey(), amount)).signers(&[&*user]).send();
    }

    pub fn action_warp(&mut self, #[range(1..90_000)] seconds: u64) {
        self.warp(seconds as i64);
    }

    pub fn action_stranger_rejected(&mut self) {
        let stranger = self.stranger.clone();
        let outcome = self.ctx.program(self.program_id).call(instruction::Pause {}).accounts(accounts::Pause {
            guardian: stranger.pubkey(),
            vault: self.vault,
        }).signers(&[&*stranger]).send();
        fuzz_assert!(outcome.map(|item| item.is_error()).unwrap_or(true));
    }

    fn action_propose_limits(&mut self) {
        self.action_propose(3);
    }

    fn action_set_keeper_now(&mut self) {
        self.action_propose(0);
        self.warp(72 * 60 * 60);
        self.action_execute(0);
    }
}

#[invariant_test]
fn invariant_test(fixture: &mut VeriyieldVault) {
    let supply = fixture.ctx.token_balance(&fixture.share_mint);
    let idle = fixture.ctx.token_balance(&fixture.vault_usdc);
    let ctokens = fixture.ctx.token_balance(&fixture.vault_ctoken);
    if idle + ctokens == 0 {
        fuzz_assert_eq!(supply, 0);
    }
    let user_shares = fixture.ctx.token_balance(&fixture.user_shares);
    if supply > 0 {
        let assets = idle + ctokens;
        let pro_rata = (user_shares as u128) * (assets as u128) / (supply as u128);
        fuzz_assert!(pro_rata <= assets as u128);
    }
}
