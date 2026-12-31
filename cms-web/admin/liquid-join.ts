// The two outer edges meet a flat surface tangentially. As the gap grows,
// the waist pinches to a point, then the two tips retract into their own edges.
export function liquidJoin(halfWidth: number, gap: number, phase: number) {
  if (phase <= 0 || phase >= 1 || gap < 0.5) return '';
  const split = 0.57;
  const mid = gap / 2;
  if (phase < split) {
    const pull = phase / split;
    const base = halfWidth * (1 - 0.52 * pull);
    const waist = halfWidth * 0.64 * (1 - pull) ** 1.3;
    const bend = waist + (base-waist) * 0.21;
    return `M${-base} 0 C${-bend} 0 ${-waist} ${mid*0.4} ${-waist} ${mid}
      S${-bend} ${gap} ${-base} ${gap} h${2*base}
      C${bend} ${gap} ${waist} ${mid*1.6} ${waist} ${mid}
      S${bend} 0 ${base} 0 Z`;
  }
  const remaining = (1 - phase) / (1 - split);
  const base = halfWidth * 0.48 * remaining;
  const tip = mid * remaining ** 2;
  const bend = base * 0.35;
  return `M${-base} 0 C${-bend} 0 ${-bend*0.4} ${tip} 0 ${tip} S${bend} 0 ${base} 0 Z
    M${-base} ${gap} C${-bend} ${gap} ${-bend*0.4} ${gap-tip} 0 ${gap-tip} S${bend} ${gap} ${base} ${gap} Z`;
}
