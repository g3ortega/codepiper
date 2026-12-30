# Add a dashboard theme

1. Copy an entry of `THEMES` in [`themePresets.ts`](../../packages/web/src/lib/themes/themePresets.ts). [`types.ts`](../../packages/web/src/lib/themes/types.ts) lists the fields.
2. Give it its own `id` and `label`, and a `description`.
3. Set `mode` to `light` or `dark`, `monacoTheme` to `vs` or `vs-dark`, and `themeColor` to the color for the browser's own bars.
4. Fill `ui` with 6-digit hex colors. Any other format throws an error when the theme is applied.
5. Fill `terminal` with the xterm.js colors.

The theme then appears in the picker. [`themeRuntime.ts`](../../packages/web/src/lib/themes/themeRuntime.ts) turns `ui` into CSS variables such as `--background`, and the terminal and the diff editor read the same entry. The browser saves the choice in `localStorage` under `codepiper.theme`.

Before you send it, look at a form, a dialog, a toast, an error and the terminal cursor and selection, on a desktop and on a phone. Muted text and borders must stay readable.
