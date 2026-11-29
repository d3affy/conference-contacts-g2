import type { Person } from './domain';

export const cardArtSize = { width: 288, height: 116 };
export const microphoneSize = 24;
export const socialLabels = { telegram: 'Telegram', x: 'X', linkedin: 'LinkedIn' } as const;
type Social = keyof typeof socialLabels;
export type CardArtwork = { name: string; socials: Social[] };

export function cardArtwork(person: Person): CardArtwork {
  const socials = (Object.keys(socialLabels) as Social[]).filter(key => person.socials[key]);
  return { name: person.name, socials };
}

function drawSocial(context: CanvasRenderingContext2D, social: Social) {
  if (social === 'linkedin') {
    context.strokeRect(1, 1, 16, 16);
    context.font = 'bold 13px system-ui, sans-serif';
    context.fillText('in', 3, 14);
    return;
  }
  context.beginPath();
  if (social === 'telegram') {
    context.moveTo(1, 7);
    context.lineTo(18, 1);
    context.lineTo(14, 17);
    context.lineTo(9, 12);
    context.lineTo(6, 15);
    context.lineTo(6, 10);
    context.closePath();
    context.stroke();
    context.beginPath();
    context.moveTo(6, 10);
    context.lineTo(14, 5);
    context.lineTo(9, 12);
    context.stroke();
    return;
  }
  context.moveTo(1, 1);
  context.lineTo(5, 1);
  context.lineTo(17, 17);
  context.lineTo(13, 17);
  context.closePath();
  context.moveTo(16, 1);
  context.lineTo(1, 17);
  context.stroke();
}

async function renderPng(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void) {
  const canvas = globalThis.document?.createElement('canvas');
  if (!canvas) return;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return;
  context.fillStyle = '#000';
  context.fillRect(0, 0, width, height);
  draw(context);
  const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  return png ? new Uint8Array(await png.arrayBuffer()) : undefined;
}

export function renderMicrophone() {
  return renderPng(microphoneSize, microphoneSize, context => {
    context.strokeStyle = '#fff';
    context.lineWidth = 2;
    context.lineCap = context.lineJoin = 'round';
    context.stroke(new Path2D('M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5 11v1a7 7 0 0 0 14 0v-1 M12 19v3 M9 22h6'));
  });
}

export function renderCardArtwork(art: CardArtwork) {
  return renderPng(cardArtSize.width, cardArtSize.height, context => drawCard(context, art));
}

function drawCard(context: CanvasRenderingContext2D, art: CardArtwork) {
  context.fillStyle = '#fff';
  context.font = '600 35px system-ui, sans-serif';
  const name = art.name.trim().replace(/\s+/gu, ' ');
  const width = cardArtSize.width - 6;
  let heading = name;
  if (context.measureText(name).width > width) {
    const letters = Array.from(name);
    do { letters.pop(); heading = letters.join('').trimEnd() + '…'; }
    while (letters.length && context.measureText(heading).width > width);
  }
  context.fillText(heading, 2, 37);

  context.strokeStyle = context.fillStyle = '#c8c8c8';
  context.lineWidth = 1.6;
  context.lineJoin = 'round';
  art.socials.forEach((social, index) => {
    context.save();
    context.translate(2 + index * 30, 97);
    drawSocial(context, social);
    context.restore();
  });

}
