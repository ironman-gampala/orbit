import type { VideoEncoding } from './bandwidth';

export type LinkQuality = 'unknown' | 'good' | 'fair' | 'poor';
export type NetworkLevel = 0 | 1 | 2 | 3;

export interface SendStats {
  packetsSent: number;
  packetsLost: number;
  roundTripTimeMs: number | null;
  availableOutgoingBitrate: number | null;
  qualityLimitationReason: string | null;
}

export interface NetworkState {
  level: NetworkLevel;
  goodStreak: number;
}

const POOR_LOSS = 0.08;
const FAIR_LOSS = 0.03;
const POOR_RTT_MS = 400;
const FAIR_RTT_MS = 250;
const RECOVER_AFTER = 3;

/** Turns two sender samples into a coarse link grade. The first sample is only a baseline. */
export function sampleQuality(previous: SendStats | null, current: SendStats, bitrateBudget: number): LinkQuality {
  if (!previous) return 'unknown';

  const sent = Math.max(0, current.packetsSent - previous.packetsSent);
  const lost = Math.max(0, current.packetsLost - previous.packetsLost);
  const total = sent + lost;
  const loss = total > 0 ? lost / total : 0;
  const rtt = current.roundTripTimeMs;
  const spare = current.availableOutgoingBitrate;
  const limited = current.qualityLimitationReason === 'bandwidth' || current.qualityLimitationReason === 'cpu';

  if (loss >= POOR_LOSS || (rtt != null && rtt >= POOR_RTT_MS) || limited) return 'poor';
  if (loss >= FAIR_LOSS || (rtt != null && rtt >= FAIR_RTT_MS) || (spare != null && spare < bitrateBudget)) return 'fair';
  return 'good';
}

/** Drop a step immediately on a poor sample. Climb back only after a short healthy streak. */
export function nextNetworkLevel(state: NetworkState, quality: LinkQuality): NetworkState {
  if (quality === 'poor') {
    return { level: Math.min(3, state.level + 1) as NetworkLevel, goodStreak: 0 };
  }
  if (quality === 'good' && state.level > 0) {
    const goodStreak = state.goodStreak + 1;
    if (goodStreak >= RECOVER_AFTER) return { level: (state.level - 1) as NetworkLevel, goodStreak: 0 };
    return { level: state.level, goodStreak };
  }
  if (quality === 'unknown') return state;
  return { level: state.level, goodStreak: 0 };
}

/** Keep the room's resolution plan, and spend a weak link on fewer frames and less bitrate. */
export function applyNetworkLimit(base: VideoEncoding, level: NetworkLevel, isScreen: boolean): VideoEncoding {
  if (level === 0) return base;

  const minFps = isScreen ? 5 : 10;
  const fpsScale = level === 1 ? 0.75 : level === 2 ? 0.5 : 0;
  const bitrateScale = level === 1 ? 0.75 : level === 2 ? 0.55 : 0.4;
  const maxFramerate = level === 3 ? minFps : Math.max(minFps, Math.round(base.maxFramerate * fpsScale));

  return {
    maxBitrate: Math.round(base.maxBitrate * bitrateScale),
    scaleResolutionDownBy: base.scaleResolutionDownBy,
    maxFramerate: Math.min(base.maxFramerate, maxFramerate),
  };
}

type StatsRow = Record<string, unknown>;

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isVideo(row: StatsRow): boolean {
  return row.kind === 'video' || row.mediaType === 'video';
}

export function parseSendStats(report: Iterable<StatsRow>): SendStats | null {
  let outbound: StatsRow | undefined;
  let remote: StatsRow | undefined;
  let pair: StatsRow | undefined;

  for (const row of report) {
    if (row.type === 'outbound-rtp' && isVideo(row)) outbound = row;
    else if (row.type === 'remote-inbound-rtp' && isVideo(row)) remote = row;
    else if (row.type === 'candidate-pair' && row.nominated === true && row.state === 'succeeded') pair = row;
  }

  const packetsSent = num(outbound?.packetsSent);
  if (packetsSent == null) return null;

  const remoteRtt = num(remote?.roundTripTime);
  const pairRtt = num(pair?.currentRoundTripTime);
  const rttSeconds = remoteRtt ?? pairRtt;

  return {
    packetsSent,
    packetsLost: num(remote?.packetsLost) ?? 0,
    roundTripTimeMs: rttSeconds == null ? null : Math.round(rttSeconds * 1000),
    availableOutgoingBitrate: num(pair?.availableOutgoingBitrate),
    qualityLimitationReason: typeof outbound?.qualityLimitationReason === 'string' ? outbound.qualityLimitationReason : null,
  };
}
