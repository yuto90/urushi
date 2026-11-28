import { Sparkles, WandSparkles } from 'lucide-react';
import { backgroundChoices, presets, type BackgroundChoice } from '../../src/backgrounds';

export function BackgroundPicker({ value, change }: { value: BackgroundChoice; change(choice: BackgroundChoice): void }) {
  return <fieldset className="background-picker">
    <legend>スライドの背景</legend>
    <div className="background-options">{backgroundChoices.map((choice) => {
      const preset = choice === 'auto' || choice === 'ai' ? undefined : presets[choice];
      return <label key={choice}>
        <input type="radio" name="background" value={choice} checked={value === choice} onChange={() => change(choice)}/>
        <span className="background-option"><span aria-hidden="true" className={`background-swatch swatch-${choice}`} style={preset ? { background: preset.paint } : undefined}>{preset ? null :
          choice === 'ai' ? <Sparkles size={16} aria-hidden="true"/> : <WandSparkles size={16} aria-hidden="true"/>}</span>
          {preset?.label ?? (choice === 'ai' ? 'AIで描く' : '自動')}</span>
      </label>;
    })}</div>
    <p>{value === 'auto' ? '背景の指示があればAIで描き、指定がなければ「墨」を使います。' : value === 'ai'
      ? 'テーマや指示に合わせて、全ページ共通の背景をAIで描きます。' : `全ページに標準背景「${presets[value].label}」を使います。`}</p>
  </fieldset>;
}
