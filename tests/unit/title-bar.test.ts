import { expect, it } from 'vitest';
import { titleBarColors } from '../../src/main/title-bar';

it('los botones de ventana siguen el tema: claro sobre blanco, oscuro sobre la superficie', () => {
  expect(titleBarColors('light')).toEqual({ color: '#ffffff', symbolColor: '#475569' });
  expect(titleBarColors('dark')).toEqual({ color: '#0b1222', symbolColor: '#94a3b8' });
});
