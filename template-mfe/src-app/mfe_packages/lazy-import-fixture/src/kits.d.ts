// The kits are plain-JavaScript stand-ins carried in kits/; these
// declarations give the MFE's own code their shapes.
declare module 'lazy-own-kit' {
  export const label: string;
}
declare module 'lazy-host-kit' {
  export function open(): Promise<string>;
}
