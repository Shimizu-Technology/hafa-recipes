// Metro gives an imported picture its asset number.
declare module '*.png' {
  const source: number;
  export default source;
}
