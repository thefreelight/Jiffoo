import qrcodegen from './qrcodegen';

/**
 * A QR code as a self-contained SVG, for the one place a customer installs an
 * eSIM without the app: the mail. SVG rather than PNG so no image encoder is
 * needed in the worker; the mail that embeds it also prints the activation
 * code as text, for clients that do not render SVG images.
 */
export function qrSvg(payload: string, margin = 4): string | null {
  if (!payload) return null;
  try {
    const qr = qrcodegen.QrCode.encodeText(payload, qrcodegen.QrCode.Ecc.MEDIUM);
    const n = qr.size;
    const total = n + margin * 2;
    const cells: string[] = [];
    for (let y = 0; y < n; y += 1) {
      for (let x = 0; x < n; x += 1) {
        if (qr.getModule(x, y)) cells.push(`M${x + margin} ${y + margin}h1v1h-1z`);
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR code">`
      + `<rect width="${total}" height="${total}" fill="#ffffff"/>`
      + `<path d="${cells.join('')}" fill="#000000"/></svg>`;
  } catch {
    return null;
  }
}

/** The SVG as an `img` src: a data URI, so the mail carries no external request. */
export function qrSvgDataUri(payload: string): string | null {
  const svg = qrSvg(payload);
  return svg ? `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}` : null;
}
