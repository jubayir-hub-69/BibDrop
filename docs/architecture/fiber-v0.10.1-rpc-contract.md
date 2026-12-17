# Fiber Network `v0.10.1` — Local Environment & JSON-RPC Contract

> **Captured:** 2026-12-17 UTC  
> **Workspace:** `d:\my projects\BibDrop`  
> **Authoritative Source Pinned:** `nervosnetwork/fiber` tag `v0.10.1` (commit `d9b6bbd74faf5b168244e3ddea5b6762a04e0a71`, `chore: upgrade to v0.10.1 (#1749)`)  
> **Additional Sources Inspected:**
> - GitHub Release `v0.10.1` (authenticated `gh api`, `releases/latest` redirect, `releases.atom`, `releases/expanded_assets/v0.10.1`, and `HEAD` checks on all 6 asset URLs)
> - `https://www.fiber.world/docs/quick-start/run-a-node/rust` (HTTP 200, page updated `2026-11-16`, `v0.10.1`)
> - `https://www.fiber.world/docs/quick-start/basic-transfer` (HTTP 200, page updated `2026-12-07`, `v0.10.1`)
> - `https://www.fiber.world/docs/build/encrypted-data-payment` (HTTP 200, `v0.10.1`)
> - Official hackathon announcement: `https://talk.nervos.org/t/show-me-the-use-case-fiber-network-product-hackathon-announcement/11371`

---

## Executive Summary (Critical Findings for BibDrop)

1. **`fnn` runs natively on Windows x86_64 — no WSL or Docker needed.** This machine has **neither WSL nor Docker installed**, and `C:` has only **3.08 GB free** (`D:` has **121.95 GB free**). Use the official `fnn_v0.10.1-x86_64-windows.tar.gz` release archive (statically linked CRT + OpenSSL) and keep all binaries, `.fiber-data/`, and caches on **`D:`**.
2. **`v0.10.1` is the latest stable release** (published `2026-11-13T23:48:46Z`). Newer tags `v0.11.0-rc1` and `v0.11.0-rc2` are prereleases. `v0.10.1` does **not** include Hosted LSP, and per hackathon rules there is no shared public LSP.
3. **`get_payment` DOES return `payment_preimage` on `Success` in `v0.10.1` (including after restart).** Field name is `payment_preimage` (not `preimage`), serialized as `"0x"` + 64 lowercase hex chars when present, or `null` otherwise. Every fulfillment path (off-chain `RemoveTlcFulfill`, early channel observation, and on-chain reconciliation) validates the preimage against `payment_hash`, writes it onto `Attempt.preimage` in RocksDB, and `store.get_payment_session` hydrates attempts on every read via `restore_payment_session`.
4. **Breaking RPC / doc-drift traps verified directly from Rust source:**
   - **`ChannelState` is PascalCase, NOT `SCREAMING_SNAKE_CASE`:** `{"state_name": "ChannelReady"}` (unit variant; no `state_flags` key). Do **not** check for `"CHANNEL_READY"` (the `encrypted-data-payment` tutorial prose writes `CHANNEL_READY`, while `v0.10.1` RPC and `basic-transfer` use `ChannelReady`).
   - **No `peer_id` field:** RPC uses `pubkey` (33-byte compressed secp256k1, serialized as **66 lowercase hex chars WITHOUT `0x`**).
   - **`HashAlgorithm` defaults to `ckb_hash` (blake2b-256), NOT `sha256`:** `new_invoice` **must** pass `"hash_algorithm": "sha256"` explicitly.
   - **`parse_invoice` allows unsigned invoices:** It calls `from_str_allowing_unsigned` (verifies signature if present, succeeds with `signature: null` if absent). BibDrop **must** reject `signature === null`.
   - **Duplicate `payment_hash` on `send_payment` returns an RPC error** when the existing session is `Created`, `Inflight`, or `Success` (or `Failed` with unresolved channel work) — it does **not** return the existing status. Always fall back to `get_payment`.
   - **`send_payment` is asynchronous:** Normally returns `status: "Created"` and `payment_preimage: null` on admission; poll `get_payment` until `Success` or `Failed`.
   - **`max_fee_amount` is clamped by `max_fee_rate`:** Effective cap is `min(max_fee_amount, ceil(amount * max_fee_rate / 1000))`, where default `max_fee_rate` is `5` (`0.5%`).
   - **Channel reserve & auto-accept math:** Every new `v0.10.1` channel requires `ChannelFeatures::V2` (`reserved_capacity = 99 CKB occupied + 1 CKB shutdown fee = 100 CKB`). Auto-accept checks the **net** `to_local_amount = funding_amount - 100 CKB` against `open_channel_auto_accept_min_ckb_funding_amount` (default `100 CKB`), so the opener needs **`>= 200 CKB` gross (`0x4a817c800`)** for default auto-accept, and the **acceptor also needs `>= 100 CKB` gross** (plus funding tx fee) — even for `one_way: true`.
   - **CLI & config:** No `--chain` flag (it is `--fiber-chain` / `FIBER_CHAIN` / `fiber.chain`). No `ckb_auth_config` section in `v0.10.1`. `$BASE_DIR/ckb/key` is **not** auto-generated and must be plaintext 64 hex chars **without `0x`** (and **without UTF-8 BOM** on PowerShell 5.1) before first start, with `FIBER_SECRET_KEY_PASSWORD` set.

---

## 1. Local Windows Runtime Environment (Verified 2026-12-17)

### 1.1 Host OS, Hardware & Disk

| Item | Observed Value |
| :--- | :--- |
| OS | `Microsoft Windows 11 Pro`, Version `10.0.26300`, Build `26300` |
| OS Architecture | `64-bit` (`PROCESSOR_ARCHITECTURE=AMD64`) |
| CPU | `13th Gen Intel(R) Core(TM) i5-1334U` (`Architecture: 9`) |
| Shell | Windows PowerShell `5.1.26100.9818` |
| Virtualization (`Win32_Processor`) | `VirtualizationFirmwareEnabled: False`, `SecondLevelAddressTranslationExtensions: False` *(caveat: Windows reports `False` here both when disabled in BIOS and when Hyper-V/VBS hypervisor is already active; not separately verified via `systeminfo`)* |
| Drive `C:` | **`3.08 GB` free** / `154.74 GB` used |
| Drive `D:` | **`121.95 GB` free** / `37.03 GB` used |

> **Disk Space Warning:** Because `C:` only has `3.08 GB` free, store extracted `fnn.exe` / `fnn-cli.exe` binaries and node data directories on `D:` (e.g., `D:\my projects\BibDrop\.fiber-data\`, which is gitignored) — do **not** use the default `$HOME\.fiber` / `$HOME\.fiber-node` path on `C:`.

### 1.2 Installed Runtimes & Toolchains

| Tool | Status | Version / Path |
| :--- | :--- | :--- |
| `node` | Installed | `v24.15.0` (`C:\Program Files\nodejs\node.exe`) |
| `npm` | Installed | `11.12.1` (`C:\Program Files\nodejs\npm.ps1`) |
| `npx` | Installed | `C:\Program Files\nodejs\npx.ps1` |
| `pnpm` | Installed | `11.1.3` (`C:\Users\bdcalling\AppData\Roaming\npm\pnpm.ps1`) |
| `yarn` | Not installed | — |
| `git` | Installed | `git version 2.54.0.windows.1` (`C:\Program Files\Git\cmd\git.exe`) |
| `gh` | Installed | `C:\Program Files\GitHub CLI\gh.exe` (authenticated to `github.com`) |
| `python` / `py` | Installed | `Python 3.12.10` (`C:\Users\bdcalling\AppData\Local\Programs\Python\Python312\python.exe`) |
| `python3` | Not installed | Windows Store app execution alias stub only |
| `rustc` | Installed | `rustc 1.95.0 (59807616e 2026-04-14)` |
| `cargo` | Installed | `cargo 1.95.0 (f2d3ce0bd 2026-03-21)` |
| `rustup` | Installed | Default: `1.95.0-x86_64-pc-windows-gnu` (targets: `x86_64-pc-windows-gnu`, `wasm32-unknown-unknown`); also installed: `1.95.0-x86_64-pc-windows-msvc` |
| `gcc` / `cmake` / `nasm` | Installed | WinLibs POSIX UCRT `mingw64\bin` (via winget) |
| `clang` / `protoc` / `vswhere` (MSVC/VS) | Not installed | Building `fnn` from source on Windows would require LLVM/clang, yasm, MSVC, and vcpkg static OpenSSL |
| `curl.exe` / `tar.exe` | Installed | `C:\WINDOWS\system32\curl.exe`, `C:\WINDOWS\system32\tar.exe` |
| `winget` / `choco` | `winget` present | `choco` not installed |
| `wsl` | **Not installed** | `C:\WINDOWS\system32\wsl.exe` stub only (`wsl -l -v` and `wsl --status` return *"The Windows Subsystem for Linux is not installed"*) |
| `docker` / `podman` / VirtualBox | **Not installed** | None found on PATH or standard install paths |
| `fnn` / `fnn-cli` / `ckb-cli` | Not installed | To be downloaded into `D:` |

### 1.3 TCP Port Check (`Get-NetTCPConnection -State Listen`)

| Port | Status | Intended BibDrop Role (aligns with `.env.example`) |
| :--- | :--- | :--- |
| `3000` | **FREE** | Unused / reserved |
| `4000` | **FREE** | Sponsor API (`SPONSOR_API_PORT=4000`) |
| `4020` | **FREE** | Seller / Photographer service (`SELLER_GALLERY_PORT=4020`) |
| `5173` | **FREE** | Web frontend (Vite, `PUBLIC_APP_URL=http://localhost:5173`) |
| `8226` | **FREE** | Suggested Seller Fiber P2P (`/ip4/127.0.0.1/tcp/8226`) |
| `8227` | **FREE** | Sponsor Fiber RPC (`SPONSOR_FIBER_RPC_URL=http://127.0.0.1:8227`) |
| `8228` | **FREE** | Suggested Sponsor Fiber P2P (`/ip4/127.0.0.1/tcp/8228`) |
| `8229` | **FREE** | Seller Fiber RPC (`SELLER_FIBER_RPC_URL=http://127.0.0.1:8229`) |

*(Note: Official `basic-transfer` docs use `8227`/`8228` for Node 1 and `8237`/`8238` for Node 2; BibDrop's `.env.example` pins `8227` and `8229` for RPC, so `8228` and `8226` keep both nodes inside the verified-free `8226–8229` block.)*

### 1.4 Native Windows Execution Plan & Caveats

- **Native binary:** `fnn_v0.10.1-x86_64-windows.tar.gz` is an official first-party build produced on `windows-2022` (`.github/workflows/release.yml:87-91`, `.github/actions/build-release-package/action.yml:36-65`) with:
  - `RUSTFLAGS=-C target-feature=+crt-static` (static MSVC CRT — no separate VC++ Redistributable DLL required)
  - `vcpkg install openssl:x64-windows-static` (static OpenSSL)
  - Release smoke-tested in CI by `helpers/smoke-test-windows-store.ps1` opening the RocksDB store.
- **No WSL or Docker required.** Avoid compiling `fnn` from source here (missing LLVM/libclang, yasm, MSVC, and tight `C:` space).
- **Windows / PowerShell 5.1 specifics:**
  1. **UTF-8 BOM hazard:** In Windows PowerShell 5.1, `Out-File -Encoding utf8` and `Set-Content -Encoding utf8` emit a UTF-8 BOM (`EF BB BF`), which breaks `hex::decode` on `ckb/key`. Write `ckb/key` using Node (`fs.writeFileSync(p, hex, 'ascii')`) or `[System.IO.File]::WriteAllText($p, $hex, [System.Text.UTF8Encoding]::new($false))`.
  2. **Graceful shutdown:** `fnn` listens for `tokio::signal::ctrl_c()` on Windows (`crates/fiber-bin/src/main.rs:668-674`). Never run two `fnn.exe` processes against the same data directory.
  3. **File permissions:** On Unix `fnn` calls `umask(0o077)` and sets `0o700` on `fiber/` and `0o400` on `fiber/sk`. On Windows it skips `umask` and sets the `readonly` attribute on `fiber/sk` (`crates/fiber-lib/src/fiber/key.rs:53-58`).
  4. **Local HTTP proxy:** If `fnn-cli.exe` or local HTTP calls return `503 Service Unavailable`, set `$env:NO_PROXY = "127.0.0.1,localhost"`.
  5. **Startup delay:** `fnn` decrypts `ckb/key` using `scrypt::Params::recommended()` (`crates/fiber-lib/src/utils/encrypt_decrypt_file.rs:15`) during `run_node` and `InfoRpcServerImpl::new`, so wait for `node_info` to respond rather than a fixed short sleep.
  6. **Execution status:** `fnn.exe` was **not** downloaded or executed during this Phase 1 research step (see Section 6).

---

## 2. Fiber Network `v0.10.1` GitHub Release & Assets

### 2.1 Release Status

- **Latest stable check:** `GET https://github.com/nervosnetwork/fiber/releases/latest` returned `HTTP/1.1 302 Found` → `https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1`.
- **Recent releases (via authenticated `gh api` — unauthenticated `api.github.com` returned rate-limit 403 for this IP):**

| Tag | Prerelease | Draft | Published (UTC) | Assets | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `v0.11.0-rc2` | `true` | `false` | `2026-12-02T05:23:42Z` | 6 | Prerelease |
| `v0.11.0-rc1` | `true` | `false` | `2026-11-27T15:34:53Z` | 6 | Prerelease (Hosted LSP, devnet/testnet only) |
| **`v0.10.1`** | **`false`** | **`false`** | **`2026-11-13T23:48:46Z`** | **6** | **Latest stable** (`target_commitish: develop`, commit `d9b6bbd74faf5b168244e3ddea5b6762a04e0a71`) |
| `v0.10.0` | `false` | `false` | `2026-11-13T00:04:16Z` | 6 | Previous stable |
| `v0.10.0-rc3` | `true` | `false` | `2026-11-12T00:00:31Z` | 6 | Prerelease |

- **`v0.10.1` release notes summary:** Introduces V2 P2P messaging (0.10 series). Existing V1 channels remain unaffected, **but new channels cannot be opened between `v0.10.x` nodes and pre-`v0.10` nodes**. Changes from `v0.10.0`: PR `#1748` (harden V2 shutdown/reestablishment recovery) and PR `#1747` (abort unconfirmed external funding channel when input is spent).

### 2.2 Exact `v0.10.1` Release Assets

Every URL below was verified `HTTP/1.1 200 OK` via `curl.exe -sIL`; SHA-256 digests are copied verbatim from GitHub's `releases/expanded_assets/v0.10.1`:

| Asset Filename | Platform / Build | Exact Size (bytes) | SHA-256 Digest | Download URL |
| :--- | :--- | ---: | :--- | :--- |
| **`fnn_v0.10.1-x86_64-windows.tar.gz`** | **Windows x86_64** (`windows-2022`, static CRT & OpenSSL) | `23,080,005` | `d4830db4d73e398d20531a512590f1231c694e4d9d42e3fe882bfd0acb5241ac` | `https://github.com/nervosnetwork/fiber/releases/download/v0.10.1/fnn_v0.10.1-x86_64-windows.tar.gz` |
| `fnn_v0.10.1-x86_64-linux-portable.tar.gz` | Linux x86_64 (`ubuntu-22.04`, `--features portable`, bundled OpenSSL) | `28,219,273` | `a60206ba5f7056ba939cb889c9468f9892f9279c4e735ff3cdd555a692586bd7` | `https://github.com/nervosnetwork/fiber/releases/download/v0.10.1/fnn_v0.10.1-x86_64-linux-portable.tar.gz` |
| `fnn_v0.10.1-x86_64-linux.tar.gz` | Linux x86_64 (`ubuntu-24.04`, non-portable) | `28,354,813` | `4baa27eb38ff8b326717877061aeaae6230f4de81c23ec7d9debbf8f2a477b99` | `https://github.com/nervosnetwork/fiber/releases/download/v0.10.1/fnn_v0.10.1-x86_64-linux.tar.gz` |
| `fnn_v0.10.1-aarch64-linux-portable.tar.gz` | Linux ARM64 (`ubuntu-22.04-arm`, portable) | `28,837,832` | `015241859f52abfd3d3c3debb4081f879b97fca73700ec007488c1468e34e06b` | `https://github.com/nervosnetwork/fiber/releases/download/v0.10.1/fnn_v0.10.1-aarch64-linux-portable.tar.gz` |
| `fnn_v0.10.1-aarch64-darwin-portable.tar.gz` | macOS Apple Silicon (`macos-15`, portable) | `23,710,638` | `8562ae74db9182412f1bc5032f490a061b63aae22d9ce9038d0bfed340f518c8` | `https://github.com/nervosnetwork/fiber/releases/download/v0.10.1/fnn_v0.10.1-aarch64-darwin-portable.tar.gz` |
| `fnn_v0.10.1-x86_64-darwin-portable.tar.gz` | macOS Intel (`macos-15-intel`, portable) | `24,344,856` | `cf61e8023aca89d19b02a4a5d8faf328715501c9076a9cde7322c8402bf05be2` | `https://github.com/nervosnetwork/fiber/releases/download/v0.10.1/fnn_v0.10.1-x86_64-darwin-portable.tar.gz` |

*(Plus GitHub's standard `Source code (zip)` and `Source code (tar.gz)`.)*

### 2.3 Archive Contents & Docker / Installer

- **Archive layout** (verified from `.github/actions/build-release-package/helpers/package-release.sh:7-9`):
  - `fnn` (or `fnn.exe` on Windows)
  - `fnn-cli` (or `fnn-cli.exe` on Windows)
  - `config/` (`config/mainnet/config.yml`, `config/testnet/config.yml`)
  - Extracted **directly at archive root** (no top-level wrapper folder) — always extract with `tar -xzf <archive> -C <target-dir>`.
  - No separate `fnn-migrate` binary (migrations are integrated into `fnn` since `v0.9.0-rc1`).
- **Docker images** (configured in `.github/workflows/release.yml:150-210`; registry pull **not** verified here): `ghcr.io/nervosnetwork/fiber:0.10.1` and `nervos/fiber:0.10.1` (`linux/amd64` + `linux/arm64`).
- **Official Windows installer script:** `https://raw.githubusercontent.com/nervosnetwork/fiber/v0.10.1/tools/install/install.ps1` (also pulls `ckb-cli` interactively). For BibDrop's two-node reproducible setup, downloading `fnn_v0.10.1-x86_64-windows.tar.gz` directly with SHA-256 verification and placing node configs in `.fiber-data/{sponsor,seller}` is cleaner and avoids `C:` usage.

---

## 3. JSON-RPC 2.0 Transport, Framing & Encoding Rules

### 3.1 Wire Framing & Server Behavior

- **Server:** `jsonrpsee 0.25.1` (`crates/fiber-lib/Cargo.toml:66`, `crates/fiber-lib/src/rpc/mod.rs`). Serves HTTP `POST` (and WebSocket for `pubsub` when enabled) on `rpc.listening_addr` (default `"[::1]:0"` in code, `"127.0.0.1:8227"` in `config/testnet/config.yml`).
- **Public bind guard (`rpc/mod.rs:251-291`):** Starting `fnn` with `rpc.listening_addr` on `0.0.0.0`, `[::]`, or any non-private/non-loopback IP **fails immediately** unless `rpc.biscuit_public_key` is set.
- **Auth:** Optional Biscuit bearer token header `Authorization: Bearer <token>` when `rpc.biscuit_public_key` is configured.
- **CORS:** Disabled by default (`rpc.cors_enabled: false`).
- **Request envelope** (verified from `crates/fiber-cli/src/rpc_client.rs:16-22, 211-233` and `basic-transfer`):
  ```json
  { "jsonrpc": "2.0", "id": 1, "method": "<method_name>", "params": [ { ... } ] }
  ```
  - For 0-argument methods (`node_info`, `list_peers`), send `"params": []` (omitting `params` also appears in docs).
  - For 1-struct methods (`connect_peer`, `open_channel`, `list_channels`, `new_invoice`, `parse_invoice`, `get_invoice`, `send_payment`, `get_payment`, etc.), wrap the single parameter object in a 1-element array: `"params": [{ ... }]`. When all fields are optional (e.g. `list_channels`), send `"params": [{}]`.
- **Errors (`crates/fiber-lib/src/rpc/utils.rs:1-36`):** Application/validation errors return `jsonrpsee::types::error::CALL_EXECUTION_FAILED_CODE` (`-32000` per `jsonrpsee` convention; crate source not fetched locally) with `data` omitted (`None`). RPC request params are **not** attached to error payloads or logs in release builds (`should_log_rpc_params()` requires `cfg!(debug_assertions)` and `FIBER_RPC_LOG_PARAMS=true`, and even then redacts keys containing `private`, `privkey`, `preimage`, `settlement_key`, `local_key`, or ending in `_secret`).
- **Optional response fields:** Structs in `fiber-json-types` do **not** attach `#[serde(skip_serializing_if = "Option::is_none")]`, so `None` serializes explicitly as JSON `null`.

### 3.2 Hex & Scalar Encoding (`crates/fiber-json-types/src/serde_utils.rs`)

| Rust JSON Type | JSON Output Format | JSON Input Acceptance | Example |
| :--- | :--- | :--- | :--- |
| `U8Hex`, `U32Hex`, `U64Hex`, `U128Hex`, `HexU32` | Lowercase `0x{:x}` (no leading zeros except `0x0`) | **Strict:** must start with lowercase `0x` (not `0X`), length `>= 3`, **rejects** redundant leading zeros (`"0x00"`, `"0x01"` rejected!) | `"0x0"`, `"0x5f5e100"` |
| `Hash256` (32 bytes) | `"0x"` + 64 lowercase hex chars (`SliceHex`) | Accepts optional `0x` or `0X`; checks hex + 32-byte length | `"0x9f86d081..."` |
| `Pubkey` (33 bytes, compressed secp256k1) | **66 lowercase hex chars, NO `0x` prefix** (`SliceHexNoPrefix`) | Accepts optional `0x` or `0X`; RPC handler validates secp256k1 curve point | `"0279be667e..."` |
| `EntityHex` (e.g., `OutPoint`, `CkbScript`) | `"0x"` + lowercase hex of Molecule bytes | Accepts optional `0x` or `0X` | `"0x..."` |
| `SliceHex` (arbitrary bytes) | `"0x"` + lowercase hex | Accepts optional `0x` or `0X` | `"0x0102"` |
| `duration_hex` (`Attribute::ExpiryTime`) | `"0x{:x}"` in **seconds** | Strips first 2 chars (`&hex_str[2..]`), parses `u64` hex (note: always send `0x` prefix!) | `"0xe10"` |
| `ckb_types::H256` (tx hashes in `Channel`) | `"0x"` + 64 lowercase hex chars | Standard `ckb-jsonrpc-types` hex | `"0x..."` |
| `ckb_jsonrpc_types::Script` | `{"code_hash":"0x...","hash_type":"type"\|"data"\|"data1"\|"data2","args":"0x..."}` | Same | See §5.3 |
| `CkbInvoice.signature` | **208 lowercase hex chars, NO `0x` prefix** (hex of 104 base32 `u5` bytes — **not** 65 raw bytes; `fiber-types/src/invoice.rs:416-428`) | N/A (response only) | `"0a1b..."` |
| `EpochNumberWithFraction` | `ckb-jsonrpc-types` `Uint64` hex string (`0x...`) | Full-value encoded `u64` per CKB RFC-0017 | `"0x..."` |

### 3.3 Unit & Hex Quick Reference (Avoid Unit-Mismatch Bugs!)

| Field | Wire Type | Unit |
| :--- | :--- | :--- |
| `amount`, `funding_amount`, `local_balance`, `remote_balance`, `offered_tlc_balance`, `received_tlc_balance`, `fee`, `max_fee_amount`, `tlc_min_value`, `open_channel_auto_accept_min_ckb_funding_amount`, `auto_accept_channel_ckb_funding_amount` | `U128Hex` or `U64Hex` | **Shannons** for CKB (`1 CKB = 100_000_000` shannons); base units for UDT |
| `InvoiceData.timestamp` | `U128Hex` | **Milliseconds** since UNIX epoch (`UNIX_EPOCH.elapsed().as_millis()`) |
| `GetPaymentCommandResult.created_at`, `.last_updated_at`, `Channel.created_at` | `U64Hex` | **Milliseconds** since UNIX epoch |
| `NewInvoiceParams.expiry`, `Attribute::ExpiryTime` | `U64Hex` / `duration_hex` | **Seconds** (relative to `timestamp`) |
| `SendPaymentCommandParams.timeout` | `U64Hex` | **Seconds** |
| `final_expiry_delta`, `final_tlc_expiry_delta`, `tlc_expiry_limit`, `tlc_expiry_delta`, `Htlc.expiry` | `U64Hex` | **Milliseconds** |
| `SendPaymentCommandParams.max_fee_rate` | `U64Hex` | **Parts per thousand (`‰`)**; default `5` (`0.5%`) |
| `tlc_fee_proportional_millionths` | `U128Hex` | **Parts per million**; default `1000` (`0.1%`) |
| `funding_fee_rate`, `commitment_fee_rate`, `shutdown_channel.fee_rate` | `U64Hex` | Shannons per KB / weight unit (`DEFAULT_FEE_RATE = 1000` = `0x3e8`) |

**Verified hex literals (`1 CKB = 100_000_000` shannons):**
- `1 CKB` = `0x5f5e100` | `5 CKB` = `0x1dcd6500` | `10 CKB` = `0x3b9aca00`
- `100 CKB` = `0x2540be400` | `150 CKB` = `0x37e11d600` | `200 CKB` = `0x4a817c800`
- `250 CKB` = `0x5d21dba00` | `400 CKB` = `0x9502f9000` | `500 CKB` = `0xba43b7400` | `1000 CKB` = `0x174876e800`
- `3600 s` (1 h) = `0xe10` | `86400 s` (24 h) = `0x15180` | `604800 s` (7 d) = `0x93a80`
- `9,600,000 ms` (160 min) = `0x927c00` | `14,400,000 ms` (4 h) = `0xdbba00` | `86,400,000 ms` (24 h) = `0x5265c00` | `1,209,600,000 ms` (14 d) = `0x48190800`

---

## 4. Exact JSON-RPC Method Reference (`v0.10.1`)

All types below are verified directly against `crates/fiber-lib/src/rpc/*.rs` and `crates/fiber-json-types/src/*.rs`.

### 4.1 `node_info` (module `info`)

- **Params:** `[]` (none)
- **Result (`NodeInfoResult`):**

| Field | Type | Notes |
| :--- | :--- | :--- |
| `version` | `string` | `"0.10.1"` (`CARGO_PKG_VERSION`) |
| `commit_hash` | `string` | Git commit info |
| `pubkey` | `Pubkey` | 66 hex chars, **no `0x`** (node identity) |
| `features` | `string[]` | Enabled feature names. Default `FeatureVector` + `gen_node_features()` enables `gossip_queries_required`, `basic_mpp_required`, `trampoline_routing_required`, and `channel_v2_optional` |
| `node_name` | `string \| null` | From `fiber.announced_node_name` |
| `addresses` | `string[]` | Multiaddr strings (only announced addresses) |
| `chain_hash` | `Hash256` | Testnet: `0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606`; Mainnet: `0x92b197aa1fba0f63633922c61c92375c9c074a93e85963554f5499fe1450d0e5` |
| `open_channel_auto_accept_min_ckb_funding_amount` | `U64Hex` | Default `0x2540be400` (`100 CKB`) |
| `auto_accept_channel_ckb_funding_amount` | `U64Hex` | Default `0x2540be400` (`100 CKB`); `0x0` disables auto-accept |
| `default_funding_lock_script` | `Script` | `secp256k1_blake160_sighash_all` (`code_hash: 0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8`, `hash_type: "type"`, `args: 0x<20B blake2b_256(pubkey)[0..20]>`) |
| `tlc_expiry_delta` | `U64Hex` | ms; default `0xdbba00` (4 h) |
| `tlc_min_value` | `U128Hex` | Default `0x0` |
| `tlc_fee_proportional_millionths` | `U128Hex` | Default `0x3e8` (`1000` = `0.1%`) |
| `channel_count` | `U32Hex` | Active channels count |
| `pending_channel_count` | `U32Hex` | Pending channels count |
| `peers_count` | `U32Hex` | Connected peers count |
| `udt_cfg_infos` | `UdtArgInfo[]` | Whitelisted UDT configs |

---

### 4.2 `connect_peer` & `list_peers` (module `peer`)

#### `connect_peer`
- **Params:** `[{ ... }]` (`ConnectPeerParams`) — **either `address` or `pubkey` is required**:

| Field | Type | Required | Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `address` | `string \| null` | Either `address` or `pubkey` | `null` | Multiaddr, e.g. `"/ip4/127.0.0.1/tcp/8226"` (or with `/p2p/<peer_id>`). **Precedence:** if `address` is `Some` (and non-empty), `pubkey` and `addr_type` are **ignored** (`rpc/peer.rs:73-91`)! |
| `pubkey` | `Pubkey \| null` | Either `address` or `pubkey` | `null` | Resolves address from locally synced network graph |
| `save` | `bool \| null` | No | **`true`** | Only applies when connecting via `address`; saves peer to peer store |
| `addr_type` | `"tcp" \| "ws" \| "wss" \| null` | No | `null` | Only applies when connecting via `pubkey` (`TransportType`, `snake_case`). Native defaults to `tcp`; WASM to `ws`/`wss` |

- **Result:** `null` (`()`). Errors if neither is provided or `address` is `""`.

#### `list_peers`
- **Params:** `[]` (none)
- **Result (`ListPeersResult`):**
  ```json
  { "peers": [ { "pubkey": "<66 hex, no 0x>", "address": "/ip4/127.0.0.1/tcp/8226" } ] }
  ```
  *(No `peer_id` field. Companion method `disconnect_peer` takes `[{"pubkey": "..."}]` and returns `null`.)*

---

### 4.3 `open_channel` (module `channel`)

Peer must already be connected via `connect_peer`. Both peers must support `ChannelFeatures::V2` (`network.rs:6707-6723`); connecting to pre-`v0.10` peers fails with `"Cannot open channel with peer ...: CHANNEL_V2 is required"`.

- **Params:** `[{ ... }]` (`OpenChannelParams`):

| Field | Type | Required | Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `pubkey` | `Pubkey` | **Yes** | — | Counterparty node pubkey |
| `funding_amount` | `U128Hex` | **Yes** | — | Gross shannons (CKB) or base units (UDT). For CKB: must satisfy `reserved_capacity <= funding_amount < u64::MAX` |
| `public` | `bool \| null` | No | **`true`** | Broadcast channel to gossip graph. **Cannot be `true` when `one_way: true`** (`"An one-way channel cannot be public"`) |
| `one_way` | `bool \| null` | No | `false` | Unidirectional private channel (must set `public: false`) |
| `funding_udt_type_script` | `Script \| null` | No | `null` | Omit for CKB |
| `shutdown_script` | `Script \| null` | No | `default_funding_lock_script` | Script receiving balance on close |
| `commitment_delay_epoch` | `EpochNumberWithFraction \| null` | No | `1` epoch | Range `1..=84` epochs (`channel.rs:348-350`) |
| `commitment_fee_rate` | `U64Hex \| null` | No | `0x3e8` (`1000`) | Min `1000`; `2 * commitment_fee` must fit inside `reserved_fee` (`1 CKB`) |
| `funding_fee_rate` | `U64Hex \| null` | No | `0x3e8` (`1000`) | Range `1000..=100_000` (`DEFAULT_FEE_RATE * 100`) |
| `tlc_expiry_delta` | `U64Hex \| null` | No | node `tlc_expiry_delta` (`0xdbba00`, 4 h) | ms; must be `>= MIN_TLC_EXPIRY_DELTA` (`9_600_000` ms = 160 min) and `>= 2/3 * commitment_delay_epoch` |
| `tlc_min_value` | `U128Hex \| null` | No | node `tlc_min_value` (`0x0`) | Minimum TLC outbound value |
| `tlc_fee_proportional_millionths` | `U128Hex \| null` | No | node default (`0x3e8` = `0.1%`) | Forwarding fee (applied on outbound hop) |
| `max_tlc_value_in_flight` | `U128Hex \| null` | No | `u128::MAX` | Immutable after open |
| `max_tlc_number_in_flight` | `U64Hex \| null` | No | `0x7d` (`125`) | Immutable after open; hard cap `MAX_TLC_NUMBER_IN_FLIGHT = 125` |

- **Result (`OpenChannelResult`):**
  ```json
  { "temporary_channel_id": "0x<64 hex>" }
  ```
  *(Note: the permanent `channel_id` returned by `list_channels` / `accept_channel` differs from `temporary_channel_id`.)*

#### Exact CKB Minimum Funding & Auto-Accept Math (`v0.10.1`)

Verified from `channel.rs:5497-5560, 6627-6699`, `fiber/config.rs:23-36`, `fiber-types/src/channel.rs:1776-1782`, and `network.rs:1771-1795, 6572-6577`:

- `ChannelFeatures::V2` uses `lock_args_len = 58` bytes (vs `57` for legacy).
- With default secp256k1 shutdown script (20-byte args `< 58`), `occupied_capacity = 8 (capacity) + 32 (code_hash) + 1 (hash_type) + 58 (args) = 99 CKB` (`9_900_000_000` shannons).
- `reserved_capacity = occupied_capacity + DEFAULT_MIN_SHUTDOWN_FEE (1 CKB) = 100 CKB` (`10_000_000_000` shannons = `0x2540be400`). *(Note: comment in `fiber/config.rs:29` still says "99 CKB for V1 commitment lock", which matches V2's 99 CKB occupied capacity.)*
- `open_channel` splits gross `funding_amount` into:
  - `reserved_ckb_amount = 100 CKB` (locked for on-chain close/shutdown fee)
  - `to_local_amount = funding_amount - 100 CKB` → reported as `local_balance` in `list_channels` and transmitted as `OpenChannel.funding_amount`.
- **Auto-accept check on receiver:**
  ```rust
  auto_accept_channel_ckb_funding_amount > 0
      && open_channel.funding_amount >= open_channel_auto_accept_min_ckb_funding_amount
  ```
  Because `open_channel.funding_amount` is the **net** `to_local_amount`, default auto-accept (`100 CKB` min) requires the opener to pass **`funding_amount >= 200 CKB` (`0x4a817c800`)** gross (`100 CKB` reserved + `100 CKB` spendable).
- **Acceptor funding requirement:** `create_inbound_channel` also runs `get_funding_and_reserved_amount`, so the **acceptor must hold and commit `>= 100 CKB`** (`0x2540be400`) + on-chain funding tx fee on testnet — **even if `one_way: true`**. Default `auto_accept_channel_ckb_funding_amount` is `100 CKB` (yielding `0` initial spendable balance on the acceptor side).
- **On-chain wallet headroom:** Both wallets also need a small CKB margin for the funding transaction miner fee (and if receiving change, `>= 61 CKB` for a standard secp256k1 change cell, or fund generously from the testnet faucet).
- **Recommended testnet demo channel:** Open with `500 CKB` (`0xba43b7400`) → `100 CKB` reserved, `400 CKB` spendable `local_balance`.

*(Companion methods: `accept_channel` takes `temporary_channel_id`, `funding_amount`, and optional `shutdown_script` / TLC params, returning `{"channel_id": "0x..."}`; `shutdown_channel` takes `channel_id`, optional `close_script`, `fee_rate` [default `0x3e8`], `force` [default `false`; if `true`, `close_script` and `fee_rate` must be omitted]; `abandon_channel` takes `channel_id`; `update_channel` updates `enabled` / TLC params; plus `open_channel_with_external_funding` and `submit_signed_funding_tx`.)*

---

### 4.4 `list_channels` (module `channel`)

- **Params:** `[{ ... }]` (`ListChannelsParams`, pass `[{}]` for all active channels):

| Field | Type | Required | Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `pubkey` | `Pubkey \| null` | No | `null` | Filter by counterparty pubkey |
| `include_closed` | `bool \| null` | No | `false` | Mutually exclusive with `only_pending` |
| `only_pending` | `bool \| null` | No | `false` | Returns opening/stale/abandoned/funding-aborted channels (including outbound records & inbound unaccepted requests). Mutually exclusive with `include_closed` |

- **Result (`ListChannelsResult`):** `{ "channels": Channel[] }`, sorted by `created_at` descending.

| `Channel` Field | Type | Notes |
| :--- | :--- | :--- |
| `channel_id` | `Hash256` | `0x...` |
| `is_public` | `bool` | — |
| `is_acceptor` | `bool` | `true` if counterparty opened the channel |
| `is_one_way` | `bool` | — |
| `channel_outpoint` | `EntityHex \| null` | `0x...` molecule-serialized `OutPoint` |
| `pubkey` | `Pubkey` | Counterparty pubkey (66 hex, **no `0x`**; **not `peer_id`**) |
| `funding_udt_type_script` | `Script \| null` | `null` for CKB |
| `state` | `ChannelState` | Adjacently-tagged object (see below) |
| `local_balance` | `U128Hex` | Spendable local balance (`to_local_amount`, **excludes** 100 CKB reserve) |
| `offered_tlc_balance` | `U128Hex` | Sum of in-flight outbound TLCs |
| `remote_balance` | `U128Hex` | Spendable remote balance (`to_remote_amount`) |
| `received_tlc_balance` | `U128Hex` | Sum of in-flight inbound TLCs |
| `pending_tlcs` | `Htlc[]` | `{ id, amount, payment_hash, expiry, forwarding_channel_id, forwarding_tlc_id, status }` |
| `latest_commitment_transaction_hash` | `H256 \| null` | `0x...` |
| `created_at` | `U64Hex` | **Milliseconds** since UNIX epoch |
| `enabled` | `bool` | Whether local outbound forwarding/channel is enabled |
| `tlc_expiry_delta` | `U64Hex` | ms |
| `tlc_fee_proportional_millionths` | `U128Hex` | millionths |
| `shutdown_transaction_hash` | `H256 \| null` | `0x...` |
| `failure_detail` | `string \| null` | Present when channel opening failed |

#### Exact `ChannelState` Serialization (`fiber-json-types/src/channel.rs:381-411`)

Annotated `#[serde(tag = "state_name", content = "state_flags")]` with **NO** `rename_all` (so `state_name` is **PascalCase**!). Flags serialize as `SCREAMING_SNAKE_CASE` joined by `"|"` with **no spaces** (or `""` when zero; `serde_utils.rs:500-505` — note the doc comment above `define_rpc_flags!` says `" | "` with spaces, while the code emits `"|"`). Unit variants omit `state_flags`.

| Variant (`state_name`) | Wire JSON Example | Valid `state_flags` Bit Names |
| :--- | :--- | :--- |
| `NegotiatingFunding` | `{"state_name":"NegotiatingFunding","state_flags":"OUR_INIT_SENT\|INIT_SENT"}` | `OUR_INIT_SENT`, `THEIR_INIT_SENT`, `INIT_SENT`, `AWAITING_EXTERNAL_FUNDING` |
| `CollaboratingFundingTx` | `{"state_name":"CollaboratingFundingTx","state_flags":"..."}` | `AWAITING_REMOTE_TX_COLLABORATION_MSG`, `PREPARING_LOCAL_TX_COLLABORATION_MSG`, `OUR_TX_COMPLETE_SENT`, `THEIR_TX_COMPLETE_SENT`, `COLLABORATION_COMPLETED` |
| `SigningCommitment` | `{"state_name":"SigningCommitment","state_flags":"..."}` | `OUR_COMMITMENT_SIGNED_SENT`, `THEIR_COMMITMENT_SIGNED_SENT`, `COMMITMENT_SIGNED_SENT` |
| `AwaitingTxSignatures` | `{"state_name":"AwaitingTxSignatures","state_flags":"..."}` | `OUR_TX_SIGNATURES_SENT`, `THEIR_TX_SIGNATURES_SENT`, `TX_SIGNATURES_SENT` |
| `AwaitingChannelReady` | `{"state_name":"AwaitingChannelReady","state_flags":"OUR_CHANNEL_READY"}` | `OUR_CHANNEL_READY`, `THEIR_CHANNEL_READY`, `CHANNEL_READY` *(note: composite flag is `1\|2`, emitted as `"OUR_CHANNEL_READY\|THEIR_CHANNEL_READY\|CHANNEL_READY"`)* |
| **`ChannelReady`** | **`{"state_name":"ChannelReady"}`** | *(unit variant — no `state_flags`)* |
| `ShuttingDown` | `{"state_name":"ShuttingDown","state_flags":"..."}` | `OUR_SHUTDOWN_SENT`, `THEIR_SHUTDOWN_SENT`, `AWAITING_PENDING_TLCS`, `DROPPING_PENDING`, `WAITING_COMMITMENT_CONFIRMATION` |
| `Closed` | `{"state_name":"Closed","state_flags":"COOPERATIVE"}` | `COOPERATIVE`, `UNCOOPERATIVE_LOCAL`, `ABANDONED`, `FUNDING_ABORTED`, `UNCOOPERATIVE_REMOTE`, `WAITING_ONCHAIN_SETTLEMENT` |
| `Stale` | `{"state_name":"Stale"}` | *(unit variant — no `state_flags`; after DB restore, pending passive audit)* |

> **Ready check for BibDrop:** `ch.state.state_name === "ChannelReady" && ch.enabled === true`. *(Do **not** match `"CHANNEL_READY"`.)*

---

### 4.5 `new_invoice` (module `invoice`)

- **Params:** `[{ ... }]` (`NewInvoiceParams`):

| Field | Type | Required | Default | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `amount` | `U128Hex` | **Yes** | — | Shannons (CKB) or base units (UDT). *(Note: `new_invoice` requires `amount`, though `CkbInvoice.amount` is `Option<U128Hex>`.)* |
| `currency` | `"Fibb" \| "Fibt" \| "Fibd"` | **Yes** | — | **PascalCase!** Must match the node's configured chain (`mainnet` → `Fibb`, `testnet` → `Fibt`, other → `Fibd`), else RPC error `"Currency must be ... with the chain network"` |
| `description` | `string \| null` | No | `null` | Max **`639` UTF-8 bytes** (`MAX_DESCRIPTION_LENGTH = 639`, checked via `desc.len()`) |
| `payment_preimage` | `Hash256 \| null` | No | auto-random if both absent | **Mutually exclusive with `payment_hash`!** Passing both fails with `BothPaymenthashAndPreimage` (`"Both payment_hash and payment_preimage are set"`). Passing neither generates a random 32-byte preimage. |
| `payment_hash` | `Hash256 \| null` | No | derived from preimage | **Mutually exclusive with `payment_preimage`!** Passing only `payment_hash` creates a **hold invoice** (must later be settled with `settle_invoice`). |
| `expiry` | `U64Hex \| null` | No | `null` (**never expires!**) | **Seconds.** No upper cap other than `u64::MAX` (`invoice.mol` defines `ExpiryTime { value: Uint64 }`). If omitted, `is_expired()` always returns `false`! |
| `fallback_address` | `string \| null` | No | `null` | CKB fallback address string |
| `final_expiry_delta` | `U64Hex \| null` | No | `MIN_TLC_EXPIRY_DELTA` (`0x927c00` = `9,600,000` ms = **160 min** in release builds) | **Milliseconds.** Must be in `[9_600_000, 1_209_600_000]` (160 min to 14 days). *(Always written into invoice `attrs` by `new_invoice`. Note: `fiber-json-types/src/invoice.rs:141` has a stale doc comment saying "Minimal value is 16 hours".)* |
| `udt_type_script` | `Script \| null` | No | `null` | Omit for CKB |
| `hash_algorithm` | `"ckb_hash" \| "sha256" \| null` | No | **`"ckb_hash"`** | **`snake_case`!** `ckb_hash` = `blake2b_256`; `sha256` = standard SHA-256. **BibDrop MUST pass `"sha256"` explicitly!** |
| `allow_mpp` | `bool \| null` | No | `null` (`false`) | Requires node `basic_mpp` feature (enabled by default). Auto-generates 32-byte `payment_secret` |
| `allow_trampoline_routing` | `bool \| null` | No | `null` (`false`) | Requires node `trampoline_routing` feature (enabled by default) |

- **Duplicate `payment_hash`:** Returns RPC error `"invoice already exists"` (`rpc/invoice.rs:274-276`).
- **Signing:** When `InvoiceRpcServerImpl` is constructed with `FiberConfig` (normal `fnn` run), it attaches `payee_pub_key` and signs with the node's secp256k1 identity key (`fiber/sk`) via `sign_ecdsa_recoverable`.
- **Result (`InvoiceResult`):**
  ```json
  {
    "invoice_address": "fibt1000000001p...",
    "invoice": { /* CkbInvoice — same shape as parse_invoice */ }
  }
  ```

---

### 4.6 `parse_invoice` (module `invoice`)

- **Params:** `[{ "invoice": "fibt..." }]` (`ParseInvoiceParams`)
- **Result (`ParseInvoiceResult`):** `{ "invoice": CkbInvoice }`:

```json
{
  "invoice": {
    "currency": "Fibt",
    "amount": "0x5f5e100",
    "signature": "<208 lowercase hex chars, NO 0x, or null>",
    "data": {
      "timestamp": "0x19b2a1c3d40",
      "payment_hash": "0x<64 hex>",
      "attrs": [
        { "description": "BibDrop finish photo" },
        { "expiry_time": "0x15180" },
        { "final_htlc_minimum_expiry_delta": "0x927c00" },
        { "hash_algorithm": "sha256" },
        { "payee_public_key": "<66 hex, NO 0x>" }
      ]
    }
  }
}
```

- **All `Attribute` variants** (`fiber-json-types/src/invoice.rs:51-79`, externally-tagged, `#[serde(rename_all = "snake_case")]`):
  - `{"final_htlc_timeout": "0x..."}` — deprecated since v0.6.0 (`U64Hex`, ms)
  - `{"final_htlc_minimum_expiry_delta": "0x..."}` — `U64Hex`, ms
  - `{"expiry_time": "0x..."}` — `duration_hex`, **seconds**
  - `{"description": "..."}` — `string`
  - `{"fallback_addr": "..."}` — `string`
  - `{"udt_script": "0x..."}` — molecule-serialized `Script` hex (`string`)
  - `{"payee_public_key": "<66 hex>"}` — `Pubkey`, **no `0x`**
  - `{"hash_algorithm": "ckb_hash" | "sha256"}` — if omitted from `attrs`, effective algorithm is **`"ckb_hash"`**!
  - `{"feature": ["..."]}` — enabled feature names (`string[]`)
  - `{"payment_secret": "0x<64 hex>"}` — `string` (with `0x` prefix; `convert.rs:542-544`)
- **Encoding checks (`fiber-types/src/invoice.rs:958-996`):** Requires Bech32m (rejects Bech32), enforces `MAX_INVOICE_DATA_LENGTH = 16,384` bytes decompressed.
- **CRITICAL signature caveat:** `parse_invoice` calls `CkbInvoice::from_str_allowing_unsigned` (`rpc/invoice.rs:293`). It **does** call `check_signature()`, which verifies the recoverable ECDSA signature against `payee_pub_key` (or recovered key if omitted) **only when `signature` is `Some`**. When `signature` is `None`, it returns `Ok(())`!
  - Therefore, on `parse_invoice`, BibDrop **must** explicitly assert: `invoice.signature !== null`, `invoice.currency === "Fibt"`, `invoice.amount !== null && BigInt(invoice.amount) === expectedShannons`, `hash_algorithm === "sha256"`, `payee_public_key === expectedSellerPubkey` (normalized lowercase, no `0x`), `udt_script` absent, `expiry_time` present and not expired (`timestamp_ms + expiry_s * 1000 > now_ms + minBufferMs`, for new invoices/payments only — allow inspecting old paid payments after expiry).

---

### 4.7 `get_invoice` (module `invoice`)

- **Params:** `[{ "payment_hash": "0x<64 hex>" }]` (`InvoiceParams`)
- **Result (`GetInvoiceResult`):**
  ```json
  {
    "invoice_address": "fibt...",
    "invoice": { /* CkbInvoice */ },
    "status": "Open"
  }
  ```
- **Exact `CkbInvoiceStatus` enum** (`fiber-json-types/src/invoice.rs:35-46`, **PascalCase**, exact casing):
  - `"Open"` — unpaid and not expired (dynamically downgraded to `"Expired"` when `invoice.is_expired()` is `true`; `rpc/invoice.rs:314`)
  - `"Cancelled"` — cancelled via `cancel_invoice` (only allowed while `Open`)
  - `"Expired"` — `timestamp + expiry * 1000 < now` (computed in ms; note `< now`, strict inequality)
  - `"Received"` — incoming TLC(s) received/held, not yet settled (hold invoice)
  - `"Paid"` — settled
- **Missing invoice:** Returns RPC error `"invoice not found"`.
- *(Companion methods: `cancel_invoice` takes `[{"payment_hash": "0x..."}]` → `GetInvoiceResult`; `settle_invoice` takes `[{"payment_hash": "0x...", "payment_preimage": "0x..."}]` → `{}`.)*

---

### 4.8 `send_payment` (module `payment`)

- **Params:** `[{ ... }]` (`SendPaymentCommandParams`):

| Field | Type | Required | Default | Validation / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `invoice` | `string \| null` | No* | `null` | Parsed via `FromStr`, which **rejects unsigned invoices** (`"invoice is not signed"`), wrong currency, and expired invoices (`"invoice is expired"`). |
| `target_pubkey` | `Pubkey \| null` | No* | from invoice | If also in invoice, must match (`"target_pubkey does not match the invoice"`) |
| `amount` | `U128Hex \| null` | No* | from invoice | If also in invoice, must match. Must satisfy `amount > 0`, and for non-UDT (CKB) **`amount < u64::MAX`** (strict `<`). |
| `payment_hash` | `Hash256 \| null` | No* | from invoice (or random if `keysend`) | If also in invoice, must match. Required when neither `invoice` nor `keysend` is set. |
| `final_tlc_expiry_delta` | `U64Hex \| null` | No | from invoice or `24 h` | **Milliseconds.** **Quirk (`payment.rs:459-475`):** if the invoice contains `final_htlc_minimum_expiry_delta` (always true for `new_invoice`), the invoice's value is used directly and any caller override is **ignored**. |
| `tlc_expiry_limit` | `U64Hex \| null` | No | `14 d` (`0x48190800`) | **Milliseconds.** Must be `>= final_tlc_expiry_delta`, `>= MIN_TLC_EXPIRY_DELTA`, and `<= 1_209_600_000`. |
| `timeout` | `U64Hex \| null` | No | `null` | **Seconds.** |
| `max_fee_amount` | `U128Hex \| null` | No | `ceil(amount * max_fee_rate / 1000)` | **Shannons.** **CRITICAL clamping (`payment.rs:439-446`):** effective cap is `min(max_fee_amount, ceil(amount * max_fee_rate / 1000))`. Raising `max_fee_amount` above `0.5%` without also raising `max_fee_rate` silently clamps to `0.5%`! |
| `max_fee_rate` | `U64Hex \| null` | No | **`0x5` (`5‰` = `0.5%`)** | Parts per thousand. Rounded **up** via `calculate_fee_with_base` (`fee.rs:160-185`). |
| `max_parts` | `U64Hex \| null` | No | `0xc` (`12`) if MPP, else `1` | Range `[1, 24]` (`PAYMENT_MAX_PARTS_LIMIT = 24`). **Quirks (`payment.rs:307-323`):** (a) if invoice has `allow_mpp: true` and caller passes `max_parts: "0x1"`, it **rejects**; (b) if invoice does **not** have `allow_mpp` and caller passes `max_parts > 1`, it **rejects** (`"payment invoice is not allow MPP"`). For BibDrop single-part payments (with `allow_mpp` omitted/false), omit `max_parts` or pass `"0x1"`. |
| `trampoline_hops` | `Pubkey[] \| null` | No | `null` | 1–5 unique pubkeys (not containing `target_pubkey`); max 1 hop when MPP enabled; incompatible with `allow_self_payment`. |
| `keysend` | `bool \| null` | No | `false` | When `true`, **forbids** both `invoice` and `payment_hash`; generates random 32-byte preimage hashed with `blake2b_256` (`ckb_hash`). |
| `udt_type_script` | `Script \| null` | No | from invoice / `null` | If also in invoice, must match. |
| `allow_self_payment` | `bool \| null` | No | `false` | Enables circular self-payment; incompatible with `trampoline_hops`. |
| `custom_records` | `Record<U32Hex, SliceHex> \| null` | No | `null` | Keys `0x0..=0xffff` (`0..=65535`; `>= 65536` reserved for internal use like BOLT04 MPP `65536`). Max total value bytes: `2048` (per `fiber-json-types` doc comment). |
| `hop_hints` | `HopHint[] \| null` | No | `null` | `{ pubkey, channel_outpoint, fee_rate, tlc_expiry_delta }`. **Rejected** (`"invoice does not support hop hints"`) unless invoice sets `allow_trampoline_routing: true` (`payment.rs:512-519`)! Not needed for direct Sponsor↔Seller channels. |
| `dry_run` | `bool \| null` | No | `false` | Builds route(s) and returns `GetPaymentCommandResult` (including estimated `fee`) without persisting a `PaymentSession` or sending TLCs. |

*\*When paying a standard Fiber invoice, passing `invoice` alone supplies `target_pubkey`, `amount`, and `payment_hash`.*

- **Internal retry limits (`payment.rs:2673-2681`, `network.rs:145`, `fiber-types/src/payment.rs:909`):** Single-part: `DEFAULT_PAYMENT_TRY_LIMIT = 5`. MPP: `max_parts * 3`.
- **Result (`GetPaymentCommandResult`):** Same schema as `get_payment` (§4.9).
- **Asynchronous admission (`payment.rs:2706-2712`):** `send_payment` does **not** wait for HTLC/TLC settlement. When the attempt is admitted (`Inflight` and not `giving_up`), it explicitly forces `response.status = "Created"` with `payment_preimage: null` and returns immediately. Always poll `get_payment` (or subscribe via `pubsub`) for `Success` / `Failed`.
- **Exact Duplicate `payment_hash` Behavior (`network.rs:5487-5498`, `payment.rs:2633-2660`):**

| Existing State for `payment_hash` | `send_payment` Outcome | Exact Behavior / Error Prefix |
| :--- | :--- | :--- |
| Live `PaymentActor` in `state.inflight_payments` | **RPC Error** | `"Payment session already exists, stop start new payment actor for <hash>"` |
| Persisted `Created` | **RPC Error** | `"Payment session already exists: <hash> with payment session status: Created"` |
| Persisted `Inflight` | **RPC Error** | `"Payment session already exists: <hash> with payment session status: Inflight"` |
| Persisted `Success` | **RPC Error** | `"Payment session already exists: <hash> with payment session status: Success"` *(does **not** return existing preimage — call `get_payment`!)* |
| Persisted `Failed`, with `has_outstanding_channel_work` (unresolved TLC still on channel) | **RPC Error** | `"Payment session <hash> has attempts that are in flight state, can not retry"` *(note: `get_payment` reports `Inflight` here)* |
| Persisted `Failed`, **no** outstanding channel work | **Allows retry** | Deletes unsettled attempts (preserving any settled MPP attempts to prevent overpayment) and starts a new session (`status: "Created"`). |

*(Note: `dry_run: true` runs after the `payment_session.status != Failed` check, so dry-running an already-`Created`/`Inflight`/`Success` `payment_hash` also errors.)*

---

### 4.9 `get_payment` (module `payment`) — & Preimage Return Verification

- **Params:** `[{ "payment_hash": "0x<64 hex>" }]` (`GetPaymentCommandParams`)
- **Result (`GetPaymentCommandResult`, `fiber-json-types/src/payment.rs:63-96`):**

| Field | Type | Notes |
| :--- | :--- | :--- |
| `payment_hash` | `Hash256` | `"0x"` + 64 lowercase hex |
| **`payment_preimage`** | **`Hash256 \| null`** | **`"0x"` + 64 lowercase hex on `Success`, else `null`!** (Exact field name is `payment_preimage`, **not** `preimage`.) |
| `status` | `PaymentStatus` | `"Created" \| "Inflight" \| "Success" \| "Failed"` |
| `created_at` | `U64Hex` | **Milliseconds** since UNIX epoch |
| `last_updated_at` | `U64Hex` | **Milliseconds** since UNIX epoch |
| `failed_error` | `string \| null` | Error message when `Failed`; cleared to `null` on `Success` |
| `fee` | `U128Hex` | Fee paid (sum across active attempts), in shannons (`"0x0"` for direct 1-hop) |
| `custom_records` | `Record<U32Hex, SliceHex> \| null` | Echoed from `session.request.custom_records` |
| `routers` | `SessionRoute[]` | **`#[cfg(debug_assertions)]` ONLY — ABSENT in official release builds!** |

- **Exact `PaymentStatus` enum** (`fiber-json-types/src/payment.rs:17-26`, **PascalCase**, exact casing):
  - `"Created"` — session created, no HTLC dispatched/acknowledged yet
  - `"Inflight"` — first-hop `AddTlc` sent, or locally failed while issued TLCs still remain unresolved (`effective_status` masks persisted `Failed` as `Inflight` while `has_outstanding_channel_work` is `true`; `payment.rs:646-653`)
  - `"Success"` — a payment TLC was fulfilled and returned its preimage
  - `"Failed"` — terminated with no unresolved channel work
- **Missing payment:** Returns RPC error `"Payment session not found: <hash>"` (`network.rs:5381-5384`).

#### Critical Verification: Does `get_payment` Return `payment_preimage` on `Success`?

**YES — confirmed across every fulfillment path and across node restarts in `v0.10.1`:**
1. **Off-chain fulfill (`crates/fiber-lib/src/fiber/payment.rs:2362-2395`):** On `RemoveTlcReason::RemoveTlcFulfill`, `PaymentActor` checks `hash_algorithm.hash(fulfill.payment_preimage) == payment_hash`, calls `attempt.set_success_status()`, sets `attempt.preimage = Some(fulfill.payment_preimage)`, persists `store.insert_attempt(attempt)`, updates `session.update_with_attempt(attempt)`, and persists `store.insert_payment_session(session)`.
2. **Early channel observation (`payment.rs:1362-1429`):** `observe_tlc_preimages` scans channel `offered_tlcs` and `session_v2.remove_effects` for `RemoveTlcFulfill`, verifies the hash, sets `attempt.preimage = Some(preimage)`, and persists both `attempt` and `session`.
3. **On-chain force-close reconciliation (`payment.rs:2489-2548`):** `handle_reconcile_onchain_fulfill` verifies the hash, sets `attempt.preimage = Some(payment_preimage)`, and persists both `attempt` and `session`.
4. **Read & restart hydration:** Although `PaymentSession.cached_attempts` is `#[serde(skip)]` (`fiber-types/src/payment.rs:901`), `store.get_payment_session` calls `self.restore_payment_session(session)` → `session.init_attempts(self)` → `self.flush_attempts(store)` → `store.get_attempts(payment_hash)` (`store/store_impl/mod.rs:101-103, 1561-1566, 1759-1765`), deserializing every persisted `Attempt` (including `preimage: Option<Hash256>`). `SendPaymentResponse::from_session_with_status` calls `session.payment_preimage()` → `self.attempts().find_map(|a| a.preimage)` (`fiber-types/src/payment.rs:1106-1108`), mapped directly to `GetPaymentCommandResult.payment_preimage` (`rpc/payment.rs:145`).
5. **Defensive check:** Because `calc_payment_status` returns `Success` when `payment_preimage().is_some() || attempts().any(is_success)`, BibDrop should still assert `res.status === "Success" && res.payment_preimage !== null` and independently verify `sha256(preimage) === payment_hash` in constant time before unlocking/sealing. *(Also note `payment.rs:2704-2706`: `delete_unsettled_attempts` on retry of a `Failed` payment preserves already-settled attempts.)*
6. **Runtime caveat:** Confirmed statically from `v0.10.1` source and `encrypted-data-payment` tutorial; not yet executed against a live `fnn.exe` binary in Phase 1.

*(Companion method: `list_payments` takes `[{"status"?: PaymentStatus, "limit"?: U64Hex, "after"?: Hash256}]` — default limit `15`, max `500` — returning `{"payments": GetPaymentCommandResult[], "last_cursor": Hash256 | null}`.)*

---

## 5. CKB Testnet Node Configuration & Operations

### 5.1 CLI Flags & Config Resolution (`crates/fiber-lib/src/config.rs`)

- **Invocation:**
  ```powershell
  $env:FIBER_SECRET_KEY_PASSWORD = "<strong-password>"
  $env:RUST_LOG = "info"
  .\fnn.exe -c .\config.yml -d .
  ```
- **Flags:**
  - `-c, --config <FILE>`: Config YAML path. **Required to exist** — `fnn` exits 1 if missing (`config.rs:183-198`). Defaults to `$BASE_DIR/config.yml` if `-d` is given, else `~/.fiber-node/config.yml`.
  - `-d, --dir <DIR>`: Base directory (default `~/.fiber-node`). **Note (`config.rs:217-219`):** `args.fiber.base_dir` is overwritten to `$BASE_DIR/fiber` and `args.ckb.base_dir` to `$BASE_DIR/ckb`. Always pass `-d` pointing to a directory on `D:`.
  - `-s, --services <LIST>`: Comma-separated (`fiber`, `rpc`, `ckb`, `cch`; case-insensitive aliases). Overrides `services:` in YAML if passed. `fiber` requires `ckb`.
  - `--fiber-chain <CHAIN>` (env `FIBER_CHAIN`, YAML `fiber.chain`): **`"mainnet"`, `"testnet"`, or a path relative to `base_dir`**. *(Note: there is **no** `--chain` flag — it is `--fiber-chain`!)*
  - `--check-validate`: Validate RocksDB store and exit.
  - `--restore <BACKUP_PATH>`: Restore DB backup and exit.

### 5.2 Key Config Sections & Options

| Section / Key | CLI / Env Override | Default | Notes |
| :--- | :--- | :--- | :--- |
| `services` | `--services` | `[]` (required) | Use `[fiber, rpc, ckb]` |
| `fiber.chain` | `--fiber-chain` / `FIBER_CHAIN` | *(required)* | `"testnet"` |
| `fiber.listening_addr` | `--fiber-listening-addr` / `FIBER_LISTENING_ADDR` | `"/ip4/0.0.0.0/tcp/0"` | Multiaddr; `config/testnet/config.yml` uses `"/ip4/0.0.0.0/tcp/8228"` |
| `fiber.announce_listening_addr` | `--fiber-announce-listening-addr` / `FIBER_ANNOUNCE_LISTENING_ADDR` | `false` | `config/testnet/config.yml` sets `true`; set `false` for local-only loopback demo nodes if you don't want local IPs announced |
| `fiber.announce_private_addr` | `--fiber-announce-private-addr` / `FIBER_ANNOUNCE_PRIVATE_ADDR` | `false` | Set `true` only if announcing private/loopback addresses |
| `fiber.announced_addrs` | `--fiber-announced-addrs` / `FIBER_ANNOUNCED_ADDRS` | `[]` | Public multiaddrs if hosted on a public server |
| `fiber.bootnode_addrs` | `--fiber-bootnode-addrs` / `FIBER_BOOTNODE_ADDRS` | `[]` | See §5.3. Official testnet bootnodes included in release config; for isolated two-node local direct-channel demos, `bootnode_addrs` can be kept or set `[]` and connected manually via `connect_peer` |
| `fiber.scripts` | `--fiber-scripts` / `FIBER_SCRIPTS` | `[]` | **Must** retain `FundingLock` and `CommitmentLock` entries from `config/testnet/config.yml` (on testnet/mainnet `ContractsContext` does not hardcode them; `ckb/contracts.rs:176-200`) |
| `fiber.open_channel_auto_accept_min_ckb_funding_amount` | `FIBER_OPEN_CHANNEL_AUTO_ACCEPT_MIN_CKB_FUNDING_AMOUNT` | `10000000000` (100 CKB) | **YAML decimal `u64` (shannons)** — compared against opener's **net** `to_local_amount` |
| `fiber.auto_accept_channel_ckb_funding_amount` | `FIBER_AUTO_ACCEPT_CHANNEL_CKB_FUNDING_AMOUNT` | `10000000000` (100 CKB) | **YAML decimal `u64` (shannons)** — `0` disables auto-accept |
| `fiber.store_sync_writes` | `FIBER_STORE_SYNC_WRITES` | `false` | Enable `true` for crash-durable RocksDB writes on production/fund-holding nodes |
| `fiber.reuse_port_for_websocket` | `FIBER_REUSE_PORT_FOR_WEBSOCKET` | `true` | Multiplexes WS on same P2P TCP port |
| `rpc.listening_addr` | `--rpc-listening-addr` / `RPC_LISTENING_ADDR` | `"[::1]:0"` | Keep loopback (`127.0.0.1:8227` / `127.0.0.1:8229`) unless `biscuit_public_key` is configured |
| `rpc.enabled_modules` | `--rpc-enabled-modules` / `RPC_ENABLED_MODULES` | `cch,channel,graph,payment,info,invoice,peer` (+ `watchtower` if compiled with feature) | Other modules: `admin`, `pubsub`, `prof` (if feature), `dev` (debug only) |
| `rpc.biscuit_public_key` | `RPC_BISCUIT_PUBLIC_KEY` | `null` | Required to bind `0.0.0.0` / `[::]` / public IP |
| `rpc.cors_enabled` | `RPC_CORS_ENABLED` | `false` | Optional `rpc.cors_allowed_origins` (`[]` = `*`) |
| `ckb.rpc_url` | `--ckb-node-rpc-url` / `CKB_NODE_RPC_URL` | `"http://127.0.0.1:8114"` | `config/testnet/config.yml` uses `"https://testnet.ckbapp.dev/"` (must support CKB indexer RPC `get_cells` for TypeID resolution & cell collection; client sets 10 s timeout + `no_proxy()`) |
| `ckb.udt_whitelist` | `CKB_UDT_WHITELIST` | `null` | Optional for CKB-only BibDrop |
| `ckb.tx_tracing_polling_interval_ms` | `CKB_TX_TRACING_POLLING_INTERVAL_MS` | `4000` | ms |
| `ckb.funding_tx_shell_builder` | `FIBER_FUNDING_TX_SHELL_BUILDER` | `null` | Runs via `cmd /C` on Windows, `sh -c` elsewhere |
| *(Note on `ckb_auth_config`)* | **Does NOT exist in `v0.10.1`** | — | `ckb_auth` appears only as a `cell_dep` comment (`tx_hash: 0x12c569a2...`) inside `fiber.scripts` in `config.yml` |

### 5.3 Official `config/testnet/config.yml` (`v0.10.1` Essential Values)

Extracted directly from `nervosnetwork/fiber@v0.10.1:config/testnet/config.yml` (comments stripped for brevity; retain `fiber.scripts` verbatim):

```yaml
fiber:
  listening_addr: "/ip4/0.0.0.0/tcp/8228"
  bootnode_addrs:
    - "/ip4/54.179.226.154/tcp/8228/p2p/Qmes1EBD4yNo9Ywkfe6eRw9tG1nVNGLDmMud1xJMsoYFKy"
    - "/ip4/16.163.7.105/tcp/8228/p2p/QmdyQWjPtbK4NWWsvy8s69NGJaQULwgeQDT5ZpNDrTNaeV"
  announce_listening_addr: true
  announced_addrs: []
  chain: testnet
  # https://github.com/nervosnetwork/fiber-scripts/blob/main/deployment/testnet/migrations/2025-02-28-111246.json
  scripts:
    - name: FundingLock
      script:
        code_hash: 0x6c67887fe201ee0c7853f1682c0b77c0e6214044c156c7558269390a8afa6d7c
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0x3cb7c0304fe53f75bb5727e2484d0beae4bd99d979813c6fc97c3cca569f10f6
        - cell_dep:
            out_point:
              tx_hash: 0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7 # ckb_auth
              index: 0x0
            dep_type: code
    - name: CommitmentLock
      script:
        code_hash: 0x740dee83f87c6f309824d8fd3fbdd3c8380ee6fc9acc90b1a748438afcdf81d8
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0xf7e458887495cf70dd30d1543cad47dc1dfe9d874177bf19291e4db478d5751b
        - cell_dep:
            out_point:
              tx_hash: 0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7 # ckb_auth
              index: 0x0
            dep_type: code

rpc:
  listening_addr: "127.0.0.1:8227"

ckb:
  rpc_url: "https://testnet.ckbapp.dev/"
  udt_whitelist:
    - name: RUSD
      script:
        code_hash: 0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a
        hash_type: type
        args: 0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0x97d30b723c0b2c66e9cb8d4d0df4ab5d7222cbb00d4a9a2055ce2e5d7f0d8b0f
      auto_accept_amount: 1000000000

services:
  - fiber
  - rpc
  - ckb
```

*(Note: `basic-transfer` also shows a `cWBTC` UDT entry; prefer the `config/testnet/config.yml` bundled in the `v0.10.1` release tarball as canonical.)*

### 5.4 Keys, `FIBER_SECRET_KEY_PASSWORD` & Testnet Funding Address

1. **`$BASE_DIR/fiber/sk` (P2P / node identity key):**
   - Auto-generated on first boot by `KeyPair::read_or_generate` (`crates/fiber-lib/src/fiber/key.rs:29-38`) as **32 raw bytes** (not password-encrypted; marked `readonly` on Windows, `0o400` on Unix).
   - Also signs invoices created by `new_invoice`.
2. **`$BASE_DIR/ckb/key` (on-chain CKB funding/wallet private key):**
   - **NOT auto-generated!** Missing file causes `decrypt_from_file` to panic on `fs::read(file).unwrap()` (`crates/fiber-lib/src/utils/encrypt_decrypt_file.rs:48`).
   - `FIBER_SECRET_KEY_PASSWORD` environment variable is **mandatory** on every start (`crates/fiber-lib/src/ckb/config.rs:124-129`).
   - On first start, place a raw 32-byte secp256k1 private key as **64 lowercase hex characters with NO `0x`/`0X` prefix and NO UTF-8 BOM** at `$BASE_DIR/ckb/key`. (Leading `0x`/`0X` returns explicit error `"key file appears to be plaintext but has an unsupported 0x prefix, please remove it"`.)
   - `fnn` automatically encrypts it in place using `VERSION (0x00) || salt (16B) || nonce (12B) || AES-256-GCM(key=scrypt::Params::recommended(password, salt), plaintext=32B_key)`. Every subsequent start requires the **same** `FIBER_SECRET_KEY_PASSWORD`.
   - Generate via Node without needing `ckb-cli` (verify the 32-byte value is a valid non-zero secp256k1 scalar `< n`):
     ```powershell
     node -e "const fs=require('fs'),c=require('crypto'); fs.mkdirSync('.fiber-data/sponsor/ckb',{recursive:true}); fs.writeFileSync('.fiber-data/sponsor/ckb/key', c.randomBytes(32).toString('hex'), 'ascii');"
     ```
     Or generate with `ckb-cli account new` + `ckb-cli account export --lock-arg <arg> --extended-privkey-path ...` (take line 1, strip `0x`, delete the exported file).
3. **Deriving/Viewing the CKB Testnet Funding Address (`ckt1...`):**
   - Neither `fnn` nor `fnn-cli` prints a Bech32m `ckt1...` address directly. Instead, call `node_info` (or `fnn-cli info`) and inspect `default_funding_lock_script`:
     ```json
     {
       "code_hash": "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8",
       "hash_type": "type",
       "args": "0x<20-byte blake160 lock_arg>"
     }
     ```
   - Encode to a **CKB2021 full-format Bech32m address** (RFC-0021):
     - HRP: `"ckt"` (testnet) / `"ckb"` (mainnet)
     - Payload bytes (54 bytes): `0x00` (full-format type) `||` `code_hash` (32 bytes) `||` `0x01` (`hash_type = "type"`; `data=0x00, data1=0x02, data2=0x04`) `||` `args` (20 bytes)
     - Encode 5-bit groups with **Bech32m** (constant `0x2bc830a3`, not Bech32).
     - Equivalently: `@ckb-ccc/ccc` (`ccc.Address.fromScript(script, client).toString()`), `@fiber-pay/sdk` (`scriptToAddress(script, 'testnet')`), or a small zero-dependency Bech32m helper in a BibDrop bootstrap script.
   - Request Pudge testnet CKB at `https://faucet.nervos.org/` for **both** Sponsor and Seller addresses (Sponsor: e.g. `>= 600–1000 CKB`; Seller: `>= 200 CKB` so it easily covers the `100 CKB` reserve + fee + change).
4. **Checking On-Chain Balance (via `https://testnet.ckbapp.dev/`):**
   ```json
   POST https://testnet.ckbapp.dev/
   {
     "jsonrpc": "2.0",
     "id": 1,
     "method": "get_cells_capacity",
     "params": [{ "script": { "code_hash": "...", "hash_type": "type", "args": "..." }, "script_type": "lock" }]
   }
   ```
   Returns `result.capacity` in `U64Hex` shannons.

### 5.5 Notes from `encrypted-data-payment` Tutorial & BibDrop Mapping

- **Crash-recovery discipline (directly applicable to BibDrop):**
  1. Persist `payment_hash` in SQLite **before** calling `send_payment`.
  2. Never reset/abandon a pending payment on HTTP timeout, connection error, or unavailable status read — only treat it as unsent after **both** a known rejection **and** a confirmed missing session from `get_payment`.
  3. On retry/restart, call `get_payment({ payment_hash })` first; if `Success`, recover `payment_preimage` even if the invoice has since expired.
- **Invoice expiry vs. historical check:** Only enforce `invoice not expired` before issuing a **new** payment — never block decrypting/checking an already-paid `payment_hash` after invoice expiry.
- **Direct channel vs. WASM Bottle routing:** The browser tutorial passes `allow_trampoline_routing: true` and `hop_hints: [lastHop]` because WASM browser nodes cannot accept inbound TCP connections and must route through Bottle. BibDrop runs two native `fnn` nodes (`Sponsor` ↔ `Seller`) with a direct channel (and/or optional public routing), so `hop_hints` and `trampoline_hops` are **not** required for the direct channel — and if ever used later, the invoice must enable `allow_trampoline_routing: true`.
- **Direct-channel concurrency & throughput:** `MAX_TLC_NUMBER_IN_FLIGHT = 125` per channel (`channel.rs:353`), comfortably above BibDrop's `MAX_CONCURRENT_PAYMENTS=6`.
- **Key derivation enhancement:** The tutorial uses the raw 32-byte AES key directly as `payment_preimage`. BibDrop additionally mixes a per-offer `derivation_secret` via HKDF-SHA256 with canonical length-prefixed AAD (so a leaked/observed `payment_preimage` alone cannot decrypt without the offer's `derivation_secret` and matching AAD).
- **Fee cap note (`.env.example` alignment):** `.env.example` sets `FIBER_MAX_FEE_SHANNONS=100000` (`0.001 CKB`) and `FIBER_MAX_FEE_RATE=5` (`0.5%`). For a direct 1-hop channel, routing fee is `0`. If routing multi-hop on small invoices (e.g. `1 CKB`), note that `max_fee_rate = 5` (`0.5%` = `0.005 CKB`) clamps `max_fee_amount` downward unless `max_fee_rate` is explicitly increased.

---

## 6. Verification Matrix (Verified vs. Unverified)

| Claim / Area | Status | Evidence |
| :--- | :--- | :--- |
| Local Windows OS, CPU, PS 5.1, Node/npm/pnpm, git, gh, Python, Rust, missing WSL/Docker, disk space, ports `3000,4000,4020,5173,8226-8229` FREE | **Verified** | Live PowerShell checks on `2026-12-17` |
| `v0.10.1` is latest stable; `v0.11.0-rc1`/`rc2` are prereleases; exact asset names, byte sizes, SHA-256 digests, HTTP 200 URLs | **Verified** | `gh api`, `releases/latest` 302, `expanded_assets/v0.10.1`, `curl.exe -sIL` |
| Archive root layout (`fnn.exe`, `fnn-cli.exe`, `config/`) & Windows static CRT/OpenSSL flags | **Verified** | `.github/workflows/release.yml`, `.github/actions/build-release-package/*` at `v0.10.1` |
| All JSON-RPC method names, parameter structs, result structs, hex rules, status enums, duplicate `payment_hash` matrix, `payment_preimage` persistence & restart hydration | **Verified (static source)** | Sparse checkout of `nervosnetwork/fiber` tag `v0.10.1` (`d9b6bbd74faf5b168244e3ddea5b6762a04e0a71`) |
| `config/testnet/config.yml` scripts, bootnodes, `ckb.rpc_url`, absence of `ckb_auth_config`, `--fiber-chain`, `FIBER_SECRET_KEY_PASSWORD` encryption format | **Verified (static source)** | `config/testnet/config.yml`, `crates/fiber-lib/src/config.rs`, `ckb/config.rs`, `fiber/config.rs`, `utils/encrypt_decrypt_file.rs` |
| `fiber.world` docs (`run-a-node/rust`, `basic-transfer`, `encrypted-data-payment`) | **Verified** | Fetched HTTP 200 on `2026-12-17` |
| Executing `fnn.exe` / `fnn-cli.exe` on this exact Windows host (and verifying Windows Defender / firewall / live testnet RPC reachability of `https://testnet.ckbapp.dev/` and bootnodes) | **Unverified** | Binary not downloaded/executed in Phase 1 (verify during Phase 2/3 bootstrap) |
| Exact numeric value `-32000` of `jsonrpsee::types::error::CALL_EXECUTION_FAILED_CODE` in `jsonrpsee 0.25.1` | **Unverified locally** | Imported symbol verified in `rpc/utils.rs:1` & version `0.25.1` in `Cargo.toml:66`; `jsonrpsee` crate source was not fetched (standard `jsonrpsee` value is `-32000`) |
| BIOS virtualization vs. active Hyper-V/VBS hypervisor | **Unverified** | `Win32_Processor` returned `False` (can be masked when hypervisor is active); irrelevant because `fnn.exe` runs natively |
| Docker image tags `ghcr.io/nervosnetwork/fiber:0.10.1` / `nervos/fiber:0.10.1` actually pushed to registries | **Unverified** | Seen in `release.yml`, not pulled (Docker not installed) |
| Live execution of `get_payment` returning `payment_preimage` across a real 2-node channel & restart | **Unverified** | Confirmed statically in `v0.10.1` Rust code; confirm via Phase 3/4 live E2E test |
| Stale upstream doc comments flagged (`invoice.rs:141` "16 hours" vs `160 min`; `fiber/config.rs:200` "1 day" vs `4 h`; `serde_utils.rs:459` `" \| "` vs `"\|"`; `docs/specs/payment-invoice.md` "32 bits" expiry vs `Uint64`; `encrypted-data-payment` prose `CHANNEL_READY` vs `ChannelReady`) | **Verified** | Compared doc comments/docs directly against executable Rust code at `v0.10.1` |
