import type { Json } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';

export interface Simulation {
  kind: 'fake-write';
  directory: string;
  serviceId: string;
  scope: string;
  behavior: 'normal' | 'drop-response' | 'reject' | 'verification-fails';
  delayMs: number;
  transport?: 'inline' | 'process';
  processFault?: 'exit-before-write' | 'exit-after-write' | 'hold-after-write';
  pauseAt?: 'after-pending' | 'after-prepared' | 'after-authorized' | 'after-consumed' | 'after-send' | 'after-receipt' | 'before-close' | 'after-retirement-prepared' | 'after-retirement-commit';
}

export interface FakeRequest {
  effectKey: string;
  scope: string;
  requestDigest: string;
  input: Json;
}

export interface SimulationDriver {
  checkSimulation(value: Simulation): Simulation;
  sendSimulation(simulation: Simulation, request: FakeRequest, expectedFramework: string): Promise<Record<string, Json>>;
  verifySimulation(simulation: Simulation, request: Omit<FakeRequest, 'input'>, expectedFramework: string): Promise<{ outcome: string; verification: string; evidence: Json }>;
  requestSimulation(
    directory: string,
    action: 'write' | 'verify' | 'ping' | 'stop' | 'scoped-read',
    payload?: Record<string, Json>,
    expectedFramework?: string,
    binding?: { serviceId: string; instanceId: string; signal?: AbortSignal }
  ): Promise<Record<string, Json>>;
}

let activeDriver: Partial<SimulationDriver> = {};

export function registerSimulationDriver(partial: Partial<SimulationDriver>): void {
  activeDriver = { ...activeDriver, ...partial };
}

export function requireSimulationDriver<K extends keyof SimulationDriver>(method: K): SimulationDriver[K] {
  const fn = activeDriver[method];
  if (typeof fn !== 'function') {
    fail('dependencyUnavailable', '未注册本地仿真驱动（需在入口或测试层注入 testkit）');
  }
  return fn as SimulationDriver[K];
}
