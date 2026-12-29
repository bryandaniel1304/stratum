/**
 * Surface SVI (Gatheral & Jacquier 2014) with power-law φ(θ). Used as the
 * generative model behind the synthetic market: the ATM total-variance term
 * structure θ_T comes from Heston expected integrated variance, the skew ρ and
 * the curvature η from the regime and the leverage state.
 *
 *   w(k, θ) = θ/2 · (1 + ρ φ k + √((φ k + ρ)² + 1 − ρ²)),   φ(θ) = η / (θ^γ (1+θ)^{1−γ})
 */
import type { SviParams } from './svi';

export interface SsviParams {
  rho: number;
  eta: number;
  gamma: number;
}

export function ssviPhi(theta: number, p: SsviParams): number {
  const t = Math.max(theta, 1e-10);
  return p.eta / (Math.pow(t, p.gamma) * Math.pow(1 + t, 1 - p.gamma));
}

export function ssviW(k: number, theta: number, p: SsviParams): number {
  const phi = ssviPhi(theta, p);
  const x = phi * k + p.rho;
  return (theta / 2) * (1 + p.rho * phi * k + Math.sqrt(x * x + 1 - p.rho * p.rho));
}

/** The raw-SVI slice equivalent to an SSVI slice at ATM total variance θ. */
export function ssviToRaw(theta: number, p: SsviParams): SviParams {
  const phi = ssviPhi(theta, p);
  const r2 = Math.max(1e-12, 1 - p.rho * p.rho);
  return {
    a: (theta / 2) * r2,
    b: (theta * phi) / 2,
    rho: p.rho,
    m: -p.rho / phi,
    sigma: Math.sqrt(r2) / phi,
  };
}

/** Sufficient condition for absence of butterfly arbitrage (G&J Thm 4.2, power law). */
export function ssviButterflySafe(theta: number, p: SsviParams): boolean {
  const phi = ssviPhi(theta, p);
  const a = theta * phi * (1 + Math.abs(p.rho));
  const b = theta * phi * phi * (1 + Math.abs(p.rho));
  return a < 4 && b <= 4;
}
