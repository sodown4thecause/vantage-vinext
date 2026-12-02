// Vite handles CSS at build time; this keeps `tsc --noEmit` happy for the
// side-effect stylesheet import shared by the popup and side panel.
declare module "*.css";
