import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CURSORS, TOOL_GROUPS, type MagnetMode, type ToolGroup } from '@candledesk/charts';
import { useActiveChart } from '../../Hooks/useActiveChart';
import { useDialog } from '../../Contexts/Dialog_Context';
import Popover from '../../Components/Popover/Popover';
import Svg_Icon from '../../Components/Svg_Icon/Svg_Icon';
import './Drawing_Toolbar.scss';

const NEXT_MAGNET: Record<MagnetMode, MagnetMode> = { off: 'weak', weak: 'strong', strong: 'off' };

/** A barra de desenho da esquerda do TradingView: um botão por grupo, com a última ferramenta usada e a seta para as outras. */
const Drawing_Toolbar = () => {
  const { t } = useTranslation();
  const dialog = useDialog();
  const chart = useActiveChart();
  const term = chart.terminal;
  const state = chart.tools;
  const [picked, setPicked] = useState<Record<string, string>>({});

  const toolOf = (g: ToolGroup) => {
    const active = g.tools.find((x) => x.id === state?.tool);
    if (active) return active;
    const id = picked[g.id] ?? term?.groupTools[g.id];
    return g.tools.find((x) => x.id === id) ?? g.tools[0];
  };
  const select = (g: ToolGroup, id: string) => {
    setPicked((p) => ({ ...p, [g.id]: id }));
    term?.selectTool(state?.tool === id ? null : id);
  };
  const cursor = CURSORS.find((c) => c.id === state?.cursorMode) ?? CURSORS[0];
  const favorite = (id: string) => chart.favoriteTools.includes(id);
  const toggleFavorite = (id: string) =>
    term?.setFavoriteTools(favorite(id) ? chart.favoriteTools.filter((x) => x !== id) : [...chart.favoriteTools, id]);

  return (
    <nav className={`drawing-toolbar ${term ? '' : 'disabled'}`} aria-label={t('drawing.title')}>
      <div className="dt-group">
        <button className={`dt-btn ${!state?.tool ? 'on' : ''}`} onClick={() => term?.selectTool(null)} title={cursor.label}>
          <Svg_Icon name={cursor.icon} />
        </button>
        <Popover
          placement="side"
          button={(open, toggle) => <button className={`dt-more ${open ? 'open' : ''}`} onClick={toggle} aria-label={t('drawing.more')} />}
        >
          {(close) => (
            <div className="dt-menu">
              {CURSORS.map((c) => (
                <button
                  key={c.id}
                  className={`menu-item ${state?.cursorMode === c.id ? 'selected' : ''}`}
                  onClick={() => {
                    term?.selectTool(null);
                    term?.setCursorMode(c.id);
                    close();
                  }}
                >
                  <Svg_Icon name={c.icon} />
                  {c.label}
                </button>
              ))}
            </div>
          )}
        </Popover>
      </div>

      {TOOL_GROUPS.map((g) => {
        const tool = toolOf(g);
        return (
          <div className="dt-group" key={g.id}>
            <button className={`dt-btn ${state?.tool === tool.id ? 'on' : ''}`} onClick={() => select(g, tool.id)} title={tool.hotkey ? `${tool.title} (${tool.hotkey})` : tool.title}>
              <Svg_Icon name={tool.icon} />
            </button>
            {g.tools.length > 1 && (
              <Popover
                placement="side"
                button={(open, toggle) => <button className={`dt-more ${open ? 'open' : ''}`} onClick={toggle} aria-label={g.title} />}
              >
                {(close) => (
                  <div className="dt-menu">
                    <div className="dt-menu-title">{g.title}</div>
                    {g.tools.map((x) => (
                      <div key={x.id} className={`menu-item dt-row ${state?.tool === x.id ? 'selected' : ''}`}>
                        <button
                          className="dt-row-main"
                          onClick={() => {
                            select(g, x.id);
                            close();
                          }}
                        >
                          <Svg_Icon name={x.icon} />
                          <span>{x.title}</span>
                          {x.hotkey && <kbd>{x.hotkey}</kbd>}
                        </button>
                        <button className={`dt-star ${favorite(x.id) ? 'on' : ''}`} onClick={() => toggleFavorite(x.id)} aria-label={t('toolbar.favorite')}>
                          ★
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </Popover>
            )}
          </div>
        );
      })}

      <span className="dt-sep" />
      <button
        className={`dt-btn ${state && state.magnet !== 'off' ? 'on' : ''}`}
        onClick={() => state && term?.setMagnet(NEXT_MAGNET[state.magnet])}
        title={t(`drawing.magnet.${state?.magnet ?? 'off'}`)}
      >
        <Svg_Icon name={state?.magnet === 'strong' ? 'magnetStrong' : 'magnet'} />
      </button>
      <button className={`dt-btn ${state?.stayInDrawingMode ? 'on' : ''}`} onClick={() => term?.setStayInDrawingMode(!state?.stayInDrawingMode)} title={t('drawing.stay')}>
        <Svg_Icon name="stayDrawing" />
      </button>
      <button className={`dt-btn ${state?.drawingsLocked ? 'on' : ''}`} onClick={() => term?.lockDrawings(!state?.drawingsLocked)} title={t('drawing.lock')}>
        <Svg_Icon name={state?.drawingsLocked ? 'lock' : 'unlock'} />
      </button>
      <button className={`dt-btn ${state?.drawingsHidden ? 'on' : ''}`} onClick={() => term?.hideDrawings(!state?.drawingsHidden)} title={t('drawing.hide')}>
        <Svg_Icon name={state?.drawingsHidden ? 'eyeOff' : 'eye'} />
      </button>
      <span className="dt-sep" />
      <button className="dt-btn" onClick={() => term?.openObjectTree()} title={t('drawing.objectTree')}>
        <Svg_Icon name="objectTree" />
      </button>
      <button
        className="dt-btn"
        onClick={async () => {
          if (term && (await dialog.confirm(t('drawing.confirmRemoveAll')))) term.removeAllDrawings();
        }}
        title={t('drawing.removeAll')}
      >
        <Svg_Icon name="trash" />
      </button>
    </nav>
  );
};

export default Drawing_Toolbar;
