# ThemeToggle

The light/dark switch at the bottom of the sidebar. A 28px icon button.

- Shows the moon in light and the sun in dark: the icon is the theme you switch to. Its `aria-label` and tooltip say the same in words ("Switch to dark mode").
- `ink-2` at rest, `ink` on a grey fill on hover, the usual focus ring.
- A click sets `<html data-theme>` and saves the choice. The page cross-fades in 200ms; under `prefers-reduced-motion` it switches at once.
- Until someone clicks it, the app follows the operating system. Settings → General → Appearance (System, Light, Dark) is the place to go back to System.
- Provide: `theme`, `onChange`.
