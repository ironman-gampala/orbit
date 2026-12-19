import { describe, expect, it } from 'vitest';
import { videoEncodingFor } from './bandwidth';
import {
  applyNetworkLimit,
  nextNetworkLevel,
  parseSendStats,
  sampleQuality,
  type NetworkLevel,
  type SendStats,
} from './link-quality';

const healthy: SendStats = {
  packetsSent: 2000,
  packetsLost: 10,
  roundTripTimeMs: 40,
  availableOutgoingBitrate: 2_000_000,
  qualityLimitationReason: 'none',
};

function after(base: SendStats, sent: number, lost: number, extra: Partial<SendStats> = {}): SendStats {
  return { ...base, packetsSent: base.packetsSent + sent, packetsLost: base.packetsLost + lost, ...extra };
}

describe('sampleQuality', () => {
  it('waits for a second sample before judging the link', () => {
    expect(sampleQuality(null, healthy, 1_500_000)).toBe('unknown');
  });

  it('treats low loss and delay as a good link', () => {
    expect(sampleQuality(healthy, after(healthy, 400, 1), 1_500_000)).toBe('good');
  });

  it('marks the link poor when packets are dropping', () => {
    expect(sampleQuality(healthy, after(healthy, 400, 40), 1_500_000)).toBe('poor');
  });

  it('marks the link poor when delay is high', () => {
    expect(sampleQuality(healthy, after(healthy, 400, 1, { roundTripTimeMs: 450 }), 1_500_000)).toBe('poor');
  });

  it('marks the link poor when the browser is already limited by bandwidth', () => {
    expect(sampleQuality(healthy, after(healthy, 400, 1, { qualityLimitationReason: 'bandwidth' }), 1_500_000)).toBe('poor');
  });

  it('marks the link fair when spare upload is tight', () => {
    expect(sampleQuality(healthy, after(healthy, 400, 4, { availableOutgoingBitrate: 900_000 }), 1_500_000)).toBe('fair');
  });
});

describe('nextNetworkLevel', () => {
  it('steps down as soon as the link turns poor', () => {
    expect(nextNetworkLevel({ level: 0, goodStreak: 2 }, 'poor')).toEqual({ level: 1, goodStreak: 0 });
  });

  it('does not climb past the lowest frame step', () => {
    expect(nextNetworkLevel({ level: 3, goodStreak: 0 }, 'poor')).toEqual({ level: 3, goodStreak: 0 });
  });

  it('recovers one step only after three good samples', () => {
    let state = { level: 2 as NetworkLevel, goodStreak: 0 };
    state = nextNetworkLevel(state, 'good');
    state = nextNetworkLevel(state, 'good');
    expect(state).toEqual({ level: 2, goodStreak: 2 });
    state = nextNetworkLevel(state, 'good');
    expect(state).toEqual({ level: 1, goodStreak: 0 });
  });

  it('holds the current step on a fair link', () => {
    expect(nextNetworkLevel({ level: 1, goodStreak: 2 }, 'fair')).toEqual({ level: 1, goodStreak: 0 });
  });
});

describe('applyNetworkLimit', () => {
  it('leaves the room encoding alone on a healthy link', () => {
    const base = videoEncodingFor(1, false);
    expect(applyNetworkLimit(base, 0, false)).toEqual(base);
  });

  it('lowers camera frame rate and bitrate as the link weakens', () => {
    const base = videoEncodingFor(1, false);
    const weak = applyNetworkLimit(base, 2, false);
    expect(weak.maxFramerate).toBeLessThan(base.maxFramerate);
    expect(weak.maxBitrate).toBeLessThan(base.maxBitrate);
    expect(weak.scaleResolutionDownBy).toBe(base.scaleResolutionDownBy);
    expect(applyNetworkLimit(base, 3, false).maxFramerate).toBe(10);
  });

  it('never drops a screen share below 5 fps or changes its resolution', () => {
    const base = videoEncodingFor(8, true);
    const weak = applyNetworkLimit(base, 3, true);
    expect(weak.maxFramerate).toBeGreaterThanOrEqual(5);
    expect(weak.scaleResolutionDownBy).toBe(1);
  });
});

describe('parseSendStats', () => {
  it('reads loss, delay, bitrate and limitation from a WebRTC stats report', () => {
    const stats = parseSendStats([
      { type: 'outbound-rtp', kind: 'video', packetsSent: 1200, framesPerSecond: 28, qualityLimitationReason: 'bandwidth' },
      { type: 'remote-inbound-rtp', kind: 'video', packetsLost: 18, roundTripTime: 0.12 },
      { type: 'candidate-pair', nominated: true, state: 'succeeded', availableOutgoingBitrate: 640000, currentRoundTripTime: 0.2 },
    ]);
    expect(stats).toEqual({
      packetsSent: 1200,
      packetsLost: 18,
      roundTripTimeMs: 120,
      availableOutgoingBitrate: 640000,
      qualityLimitationReason: 'bandwidth',
    });
  });
});
