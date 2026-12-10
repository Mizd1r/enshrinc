//! SHA-256 backends.
//!
//! On Solana every hash is one `sol_sha256` syscall over a list of slices (no copies).
//! Elsewhere we use `sha2::compress256` and cache the midstate of the constant first
//! block `pk_seed ‖ 0^48` of every tweakable hash, which halves signer work.

#[cfg(not(target_os = "solana"))]
use sha2::compress256;

pub const ZEROS48: [u8; 48] = [0u8; 48];

#[cfg(target_os = "solana")]
#[inline(always)]
pub fn sha256v(parts: &[&[u8]]) -> [u8; 32] {
    let mut out = [0u8; 32];
    // SAFETY: `&[&[u8]]` has the (ptr, len) layout the syscall expects.
    unsafe {
        solana_define_syscall::definitions::sol_sha256(
            parts as *const [&[u8]] as *const u8,
            parts.len() as u64,
            out.as_mut_ptr(),
        );
    }
    out
}

#[cfg(not(target_os = "solana"))]
pub fn sha256v(parts: &[&[u8]]) -> [u8; 32] {
    let mut s = Stream::new();
    for p in parts {
        s.update(p);
    }
    s.finalize()
}

#[cfg(not(target_os = "solana"))]
const IV: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

/// Minimal streaming SHA-256 that can resume from a midstate.
#[cfg(not(target_os = "solana"))]
#[derive(Clone)]
pub struct Stream {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total: u64,
}

#[cfg(not(target_os = "solana"))]
impl Stream {
    pub fn new() -> Self {
        Self { state: IV, buf: [0; 64], buf_len: 0, total: 0 }
    }
    pub fn from_midstate(state: [u32; 8], consumed: u64) -> Self {
        debug_assert!(consumed % 64 == 0);
        Self { state, buf: [0; 64], buf_len: 0, total: consumed }
    }
    pub fn state(&self) -> [u32; 8] {
        debug_assert!(self.buf_len == 0);
        self.state
    }
    #[inline]
    fn block(&mut self) {
        let b = sha2::digest::generic_array::GenericArray::from_slice(&self.buf);
        compress256(&mut self.state, core::slice::from_ref(b));
    }
    pub fn update(&mut self, mut data: &[u8]) {
        self.total += data.len() as u64;
        while !data.is_empty() {
            let take = core::cmp::min(64 - self.buf_len, data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                self.block();
                self.buf_len = 0;
            }
        }
    }
    pub fn finalize(mut self) -> [u8; 32] {
        let bits = self.total.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..].fill(0);
            self.block();
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..].copy_from_slice(&bits.to_be_bytes());
        self.block();
        let mut out = [0u8; 32];
        for (i, w) in self.state.iter().enumerate() {
            out[4 * i..4 * i + 4].copy_from_slice(&w.to_be_bytes());
        }
        out
    }
}

/// Tweakable-hash context: `Th(adrs, m) = sha256(pk_seed ‖ 0^48 ‖ adrs ‖ m)[:16]`.
pub struct Th {
    pub pk_seed: [u8; 16],
    #[cfg(not(target_os = "solana"))]
    mid: [u32; 8],
}

impl Th {
    pub fn new(pk_seed: &[u8; 16]) -> Self {
        #[cfg(not(target_os = "solana"))]
        {
            let mut s = Stream::new();
            s.update(pk_seed);
            s.update(&ZEROS48);
            Self { pk_seed: *pk_seed, mid: s.state() }
        }
        #[cfg(target_os = "solana")]
        {
            Self { pk_seed: *pk_seed }
        }
    }

    /// `sha256(pk_seed ‖ 0^48 ‖ adrs ‖ m1 ‖ m2)[:16]`
    #[inline]
    pub fn t(&self, adrs: &[u8], m1: &[u8], m2: &[u8]) -> [u8; 16] {
        #[cfg(target_os = "solana")]
        let h = if m2.is_empty() {
            sha256v(&[&self.pk_seed, &ZEROS48, adrs, m1])
        } else {
            sha256v(&[&self.pk_seed, &ZEROS48, adrs, m1, m2])
        };
        #[cfg(not(target_os = "solana"))]
        let h = {
            let mut s = Stream::from_midstate(self.mid, 64);
            s.update(adrs);
            s.update(m1);
            s.update(m2);
            s.finalize()
        };
        let mut out = [0u8; 16];
        out.copy_from_slice(&h[..16]);
        out
    }
}

/// Address serialisation: `height(1) ‖ index(8, BE) ‖ type(1) ‖ w1 ‖ w2 ‖ w3 (4 BE each)`.
#[inline]
pub fn adrs(height: u8, index: u64, typ: u8, w1: u32, w2: u32, w3: u32) -> [u8; 22] {
    let mut a = [0u8; 22];
    a[0] = height;
    a[1..9].copy_from_slice(&index.to_be_bytes());
    a[9] = typ;
    a[10..14].copy_from_slice(&w1.to_be_bytes());
    a[14..18].copy_from_slice(&w2.to_be_bytes());
    a[18..22].copy_from_slice(&w3.to_be_bytes());
    a
}

/// `base_2b` exactly as in the reference (missing trailing bits read as zero).
pub fn base_2b<const OUT: usize>(x: &[u8], b: u32) -> [u32; OUT] {
    let mut out = [0u32; OUT];
    let mut j = 0usize;
    let mut bits: u32 = 0;
    let mut total: u64 = 0;
    for o in out.iter_mut() {
        while bits < b {
            total = (total << 8) | (*x.get(j).unwrap_or(&0) as u64);
            j += 1;
            bits += 8;
        }
        bits -= b;
        *o = (total >> bits) as u32;
        total &= (1u64 << bits) - 1;
    }
    out
}
