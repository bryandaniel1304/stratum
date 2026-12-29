/**
 * Heston stochastic volatility with Merton log-normal jumps.
 *
 *   dS/S = (r − q − λ κ̄) dt + √v dW₁ + (J − 1) dN,   ln J ~ N(μ_J, σ_J²)
 *   dv   = κ (θ − v) dt + ξ √v dW₂,                  d⟨W₁,W₂⟩ = ρ dt
 *
 * Variance is advanced with Andersen's Quadratic-Exponential (QE) scheme and
 * log-spot with Andersen's central discretisation (γ₁ = γ₂ = ½), which stays
 * accurate for multi-hour/overnight steps where Euler schemes fail. Jumps are
 * compensated so S stays a martingale under the risk-neutral drift.
 */
import type { Rng } from './rng';

export interface HestonJumpParams {
  kappa: number;
  theta: number;
  xi: number;
  rho: number;
  /** Jump intensity per year. */
  lambda: number;
  /** Mean log-jump. */
  muJ: number;
  /** Std-dev of log-jump. */
  sigmaJ: number;
}

export interface HestonStepResult {
  logS: number;
  v: number;
  jumpCount: number;
  jumpLog: number;
}

const PSI_C = 1.5;

export function jumpCompensator(p: HestonJumpParams): number {
  return p.lambda * (Math.exp(p.muJ + 0.5 * p.sigmaJ * p.sigmaJ) - 1);
}

/** Annualised variance contributed by jumps: λ (μ_J² + σ_J²). */
export function jumpVariance(p: HestonJumpParams): number {
  return p.lambda * (p.muJ * p.muJ + p.sigmaJ * p.sigmaJ);
}

/** E[(1/T)∫₀ᵀ v_t dt] given v₀ (the Heston variance-swap level). */
export function expectedAvgVariance(v0: number, p: HestonJumpParams, T: number): number {
  if (T <= 0) return v0;
  const kT = p.kappa * T;
  const f = kT > 1e-8 ? (1 - Math.exp(-kT)) / kT : 1 - kT / 2;
  return p.theta + (v0 - p.theta) * f;
}

/** One QE step of size dt (years) with additional drift `mu` (r − q + extra). */
export function hestonQEStep(logS: number, v: number, p: HestonJumpParams, mu: number, dt: number, rng: Rng): HestonStepResult {
  const { kappa, theta, xi, rho } = p;
  const ekt = Math.exp(-kappa * dt);
  const m = theta + (v - theta) * ekt;
  const s2 = (v * xi * xi * ekt * (1 - ekt)) / kappa + (theta * xi * xi * (1 - ekt) * (1 - ekt)) / (2 * kappa);
  const psi = s2 / (m * m);
  let vNext: number;
  if (psi <= PSI_C) {
    const inv = 2 / psi;
    const b2 = inv - 1 + Math.sqrt(inv) * Math.sqrt(Math.max(inv - 1, 0));
    const a = m / (1 + b2);
    const z = rng.normal() + Math.sqrt(b2);
    vNext = a * z * z;
  } else {
    const pp = (psi - 1) / (psi + 1);
    const beta = (1 - pp) / m;
    const u = rng.next();
    vNext = u <= pp ? 0 : Math.log((1 - pp) / (1 - u)) / beta;
  }
  const g1 = 0.5;
  const g2 = 0.5;
  const K0 = (-rho * kappa * theta * dt) / xi;
  const K1 = g1 * dt * ((kappa * rho) / xi - 0.5) - rho / xi;
  const K2 = g2 * dt * ((kappa * rho) / xi - 0.5) + rho / xi;
  const K3 = g1 * dt * (1 - rho * rho);
  const K4 = g2 * dt * (1 - rho * rho);
  const comp = jumpCompensator(p);
  let ls = logS + (mu - comp) * dt + K0 + K1 * v + K2 * vNext + Math.sqrt(Math.max(K3 * v + K4 * vNext, 0)) * rng.normal();
  const n = rng.poisson(p.lambda * dt);
  let jl = 0;
  for (let i = 0; i < n; i++) jl += p.muJ + p.sigmaJ * rng.normal();
  ls += jl;
  return { logS: ls, v: vNext, jumpCount: n, jumpLog: jl };
}
