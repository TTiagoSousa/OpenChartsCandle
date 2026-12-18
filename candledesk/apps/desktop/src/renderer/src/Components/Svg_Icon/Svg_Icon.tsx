import { ICONS } from '@candledesk/charts';

/** Os ícones do próprio gráfico, para as barras da app ficarem iguais às do terminal. */
const Svg_Icon = ({ name, size = 28 }: { name: string; size?: number }) => {
  const markup = ICONS[name];
  if (!markup) return null;
  const html = size === 28 ? markup : markup.replace(/width="28" height="28"/, `width="${size}" height="${size}"`);
  return <span className="svg-icon" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: html }} />;
};

export default Svg_Icon;
