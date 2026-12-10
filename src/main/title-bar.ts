import type { Theme } from '../shared/contracts';

// Botones nativos de Windows (minimizar, maximizar, cerrar): mismos colores que la cabecera del shell en cada tema.
export const titleBarColors = (theme: Theme) => theme === 'dark'
  ? { color: '#0b1222', symbolColor: '#94a3b8' }
  : { color: '#ffffff', symbolColor: '#475569' };
