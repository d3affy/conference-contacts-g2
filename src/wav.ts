/** Wrap signed 16-bit, 16 kHz mono PCM in a standards-compliant WAV. */
export function pcm16MonoWav(pcm: Uint8Array, sampleRate = 16000): ArrayBuffer {
  const data = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(data.buffer);
  const text = (offset: number, value: string) => [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + pcm.byteLength, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, pcm.byteLength, true);
  data.set(pcm, 44); return data.buffer;
}
