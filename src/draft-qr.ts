import QRCode from 'qrcode';

/** Render a draft URL as a scannable QR code on the supplied canvas. */
export async function showDraftQr(
  canvas: HTMLCanvasElement,
  url: string,
): Promise<void> {
  await QRCode.toCanvas(canvas, url, {
    scale: 5,
    margin: 4,
    color: {
      dark: '#000000',
      light: '#ffffff',
    },
  });
}
