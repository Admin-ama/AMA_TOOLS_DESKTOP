import type { SplashPhase, Theme } from '../shared/contracts';

// Botones nativos de Windows (minimizar, maximizar, cerrar): mismos colores que lo que tienen debajo.
// La pantalla de arranque es oscura en ambos temas (su borde es #020617); después, la cabecera del shell según el tema.
export const titleBarColors = (theme: Theme, splash: SplashPhase) => {
  if (splash !== 'done') return { color: '#020617', symbolColor: '#94a3b8' };
  return theme === 'dark'
    ? { color: '#0b1222', symbolColor: '#94a3b8' }
    : { color: '#ffffff', symbolColor: '#475569' };
};
