import { expect, it } from 'vitest';
import { titleBarColors } from '../../src/main/title-bar';

it('los botones de ventana siguen el tema: claro sobre blanco, oscuro sobre la superficie', () => {
  expect(titleBarColors('light', 'done')).toEqual({ color: '#ffffff', symbolColor: '#475569' });
  expect(titleBarColors('dark', 'done')).toEqual({ color: '#0b1222', symbolColor: '#94a3b8' });
});

it('mientras se ve la pantalla de arranque, los botones se funden con su fondo oscuro en cualquier tema', () => {
  for (const theme of ['light', 'dark'] as const) for (const phase of ['loading', 'leaving'] as const) {
    expect(titleBarColors(theme, phase)).toEqual({ color: '#020617', symbolColor: '#94a3b8' });
  }
});
