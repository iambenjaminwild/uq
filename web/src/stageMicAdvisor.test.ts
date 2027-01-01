import { describe, expect, it } from 'vitest';
import { bluetoothLatencyWarning, classifyMicLevel, detectBluetoothDeviceLabels, seatStatusText } from './stageMicAdvisor';

describe('stageMicAdvisor', () => {
  it('classifies mic RMS levels into clear player hints', () => {
    expect(classifyMicLevel(0).grade).toBe('silent');
    expect(classifyMicLevel(0.02)).toEqual({
      grade: 'too-quiet',
      message: 'Your mic is too quiet — move closer or speak up.',
    });
    expect(classifyMicLevel(0.35).grade).toBe('good');
    expect(classifyMicLevel(0.95).grade).toBe('clipping');
  });

  it('detects Bluetooth headset labels and emits a latency/echo warning', () => {
    expect(detectBluetoothDeviceLabels(['iPhone Microphone', 'AirPods Pro'])).toEqual(['AirPods Pro']);
    expect(bluetoothLatencyWarning(['iPhone Microphone'])).toBeNull();
    expect(bluetoothLatencyWarning(['Galaxy Buds Live'])).toContain('latency and echo');
  });

  it('reports clear audience/seat/reconnect state messages', () => {
    expect(seatStatusText({ role: 'audience', hasOpenSeat: false, connected: true })).toContain('audience until a seat opens');
    expect(seatStatusText({ role: 'audience', hasOpenSeat: true, connected: true })).toContain('without leaving the room');
    expect(seatStatusText({ role: 'player', hasOpenSeat: false, connected: false })).toContain('Reconnecting');
  });
});
