/** Geometry read back from a rendered SVG, for layout tests. */

/** The top edge of every drawn node, read back from the SVG: a rect's y, a
 * circle's cy - r, the smallest y of a path. */
export const tops = (svg: string): Map<string, number> => {
  const out = new Map<string, number>();
  const re = /<g id="[^"]*" data-id="([^"]*)" class="([^"]*)"[^>]*>(?:<title>[^<]*<\/title>)?<(rect|circle|path) ([^>]*)>/g;
  for (const [, id, , shape, attrs] of svg.matchAll(re)) {
    const num = (name: string) => Number(new RegExp(`\\b${name}="(-?[\\d.]+)"`).exec(attrs)?.[1]);
    if (shape === "rect") out.set(id, num("y"));
    else if (shape === "circle") out.set(id, num("cy") - num("r"));
    else {
      const d = /\bd="([^"]*)"/.exec(attrs)?.[1] ?? "";
      const ys = [...d.matchAll(/-?[\d.]+,(-?[\d.]+)/g)].map((m) => Number(m[1]));
      out.set(id, Math.min(...ys));
    }
  }
  return out;
};
