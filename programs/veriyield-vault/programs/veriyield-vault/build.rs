use std::env;
use std::fs;
use std::path::PathBuf;

const MAINNET_MINT: &str = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MAINNET_MARKET: &str = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
const MAINNET_RESERVE: &str = "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59";
const MAINNET_SCOPE_PRICES: &str = "3t4JZcueEzTbVP6kLxXrL3VpWx45jDer4eqysweBchNH";
const MAINNET_SCOPE_PROGRAM: &str = "HFn8GnPADiny6XqUoWE8uRPPxb29ikn4yTuPa9MF2fWJ";

fn main() {
    println!("cargo:rerun-if-env-changed=VAULT_DEVNET_PINS");
    println!("cargo:rerun-if-env-changed=VAULT_DEVNET_PROGRAM_ID");
    println!("cargo:rerun-if-env-changed=CARGO_FEATURE_DEVNET");
    if env::var("CARGO_FEATURE_DEVNET").is_err() {
        return;
    }
    let program_id = env::var("VAULT_DEVNET_PROGRAM_ID").unwrap_or_else(|_| {
        panic!("devnet feature requires VAULT_DEVNET_PROGRAM_ID from the devnet program keypair")
    });
    if !is_base58(&program_id) {
        panic!("devnet program id is not a base58 address");
    }
    if program_id == "Hg8sRWsUU5BsY2S3BJ3AwzwkesysVYjZTY6vR12QNQUL" {
        panic!("devnet build refuses the default program id");
    }
    let id_out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("devnet_program_id.rs");
    fs::write(
        id_out,
        format!("anchor_lang::declare_id!(\"{program_id}\");\n"),
    )
    .expect("write devnet program id");
    let path = env::var("VAULT_DEVNET_PINS").unwrap_or_else(|_| {
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap())
            .join("../../devnet-pins.json")
            .display()
            .to_string()
    });
    println!("cargo:rerun-if-changed={path}");
    let raw = fs::read_to_string(&path).unwrap_or_else(|_| {
        panic!("devnet feature requires a pins file written by the setup script: {path}")
    });
    let pins = parse_pins(&raw);
    for (name, value) in &pins {
        assert!(is_base58(value), "devnet pin {name} is not a base58 address");
    }
    let mint = field(&pins, "usdcMint");
    let market = field(&pins, "market");
    let reserve = field(&pins, "reserve");
    let scope_prices = field(&pins, "scopePrices");
    let scope_program = field(&pins, "scopeProgram");
    if mint == MAINNET_MINT
        || market == MAINNET_MARKET
        || reserve == MAINNET_RESERVE
        || scope_prices == MAINNET_SCOPE_PRICES
        || scope_program == MAINNET_SCOPE_PROGRAM
    {
        panic!("devnet build refuses mainnet mint, market, reserve, or Scope pins");
    }
    let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("devnet_pins.rs");
    let body = format!(
        "pub const KLEND_PROGRAM_ID: Pubkey = pubkey!(\"{}\");\n\
         pub const KAMINO_MAIN_MARKET: Pubkey = pubkey!(\"{}\");\n\
         pub const KAMINO_USDC_RESERVE: Pubkey = pubkey!(\"{}\");\n\
         pub const USDC_MINT: Pubkey = pubkey!(\"{}\");\n\
         pub const SCOPE_PROGRAM_ID: Pubkey = pubkey!(\"{}\");\n\
         pub const SCOPE_PRICES: Pubkey = pubkey!(\"{}\");\n\
         pub const FARMS_PROGRAM_ID: Pubkey = pubkey!(\"{}\");\n\
         pub const KAMINO_MARKET_AUTHORITY: Pubkey = pubkey!(\"{}\");\n\
         pub const USDC_LIQUIDITY_SUPPLY: Pubkey = pubkey!(\"{}\");\n\
         pub const USDC_COLLATERAL_MINT: Pubkey = pubkey!(\"{}\");\n",
        field(&pins, "klendProgram"),
        market,
        reserve,
        mint,
        scope_program,
        scope_prices,
        field(&pins, "farmsProgram"),
        field(&pins, "marketAuthority"),
        field(&pins, "liquiditySupply"),
        field(&pins, "collateralMint"),
    );
    fs::write(out, body).expect("write devnet pins");
}

fn field<'a>(pins: &'a [(String, String)], name: &str) -> &'a str {
    pins.iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
        .unwrap_or_else(|| panic!("devnet pins file is missing {name}"))
}

fn parse_pins(raw: &str) -> Vec<(String, String)> {
    let mut pins = Vec::new();
    for key in [
        "klendProgram",
        "market",
        "reserve",
        "usdcMint",
        "scopeProgram",
        "scopePrices",
        "farmsProgram",
        "marketAuthority",
        "liquiditySupply",
        "collateralMint",
    ] {
        let needle = format!("\"{key}\"");
        let at = raw.find(&needle).unwrap_or_else(|| panic!("devnet pins file is missing {key}"));
        let after = &raw[at + needle.len()..];
        let colon = after.find(':').expect("pin colon");
        let rest = after[colon + 1..].trim_start();
        let start = rest.find('"').expect("pin quote") + 1;
        let end = rest[start..].find('"').expect("pin end");
        pins.push((key.to_string(), rest[start..start + end].to_string()));
    }
    pins
}

fn is_base58(value: &str) -> bool {
    let len = value.len();
    (32..=44).contains(&len)
        && value.bytes().all(|byte| {
            matches!(byte, b'1'..=b'9' | b'A'..=b'H' | b'J'..=b'N' | b'P'..=b'Z' | b'a'..=b'k' | b'm'..=b'z')
        })
}
