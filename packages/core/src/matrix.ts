/** Small affine-matrix helpers shared by the renderer and the importer. */

/** Affine matrix [a b c d e f]: x' = a x + c y + e, y' = b x + d y + f. */
export type Matrix = [number, number, number, number, number, number];

export function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function apply(m: Matrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function placement(pinX: number, pinY: number, angle: number, flipX: boolean, flipY: boolean, locX: number, locY: number): Matrix {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const sx = flipX ? -1 : 1;
  const sy = flipY ? -1 : 1;
  const m: Matrix = [cos * sx, sin * sx, -sin * sy, cos * sy, pinX, pinY];
  return multiply(m, [1, 0, 0, 1, -locX, -locY]);
}
