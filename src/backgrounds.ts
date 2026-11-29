// A deck stores only the preset ID. The same paints are used for the editor swatches and slides.
export const presetIds = ['ink', 'grid', 'ripple'] as const;
export const backgroundChoices = ['auto', ...presetIds, 'ai'] as const;
export type PresetId = typeof presetIds[number];
export type BackgroundChoice = typeof backgroundChoices[number];

export const presets: Record<PresetId, { label: string; paint: string }> = {
  ink: {
    label: '墨',
    paint: 'radial-gradient(ellipse at 97% 102%, #48402e 0%, transparent 43%), linear-gradient(135deg, #0e131a, #1d232a)',
  },
  grid: {
    label: '青図',
    paint: 'linear-gradient(90deg, #102335, transparent 78%), linear-gradient(#36526a var(--grid-line, 1.4%), transparent 0) 0 0 / 5% 8.89%, linear-gradient(90deg, #36526a var(--grid-line, 1.4%), transparent 0) 0 0 / 5% 8.89%, #172e42',
  },
  ripple: {
    label: '波紋',
    paint: 'linear-gradient(108deg, #251d2c 3%, transparent 75%), repeating-radial-gradient(ellipse at 109% 110%, #513443 0% 5.8%, #845463 6% 6.8%, #412d3c 7% 11.5%)',
  },
};
