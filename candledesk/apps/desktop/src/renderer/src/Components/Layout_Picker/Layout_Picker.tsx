import { LAYOUTS, layoutById, layoutCount, type LayoutDef } from '@candledesk/shared';
import { useTranslation } from 'react-i18next';
import Popover from '../Popover/Popover';
import './Layout_Picker.scss';

const Layout_Icon = ({ layout }: { layout: LayoutDef }) => (
  <span
    className="layout-icon"
    style={{
      gridTemplateAreas: layout.areas.map((row) => `"${row}"`).join(' '),
      gridTemplateColumns: `repeat(${layout.areas[0].split(' ').length}, 1fr)`,
      gridTemplateRows: `repeat(${layout.areas.length}, 1fr)`,
    }}
  >
    {Array.from({ length: layoutCount(layout) }, (_, i) => (
      <span key={i} style={{ gridArea: 'abcdefgh'[i] }} />
    ))}
  </span>
);

const Layout_Picker = ({ value, onChange }: { value: string; onChange: (id: string) => void }) => {
  const { t } = useTranslation();
  const current = layoutById(value);
  return (
    <Popover
      align="right"
      button={(open, toggle) => (
        <button className={`icon-btn ${open ? 'on' : ''}`} onClick={toggle} title={t('layout.title')} aria-label={t('layout.title')}>
          <Layout_Icon layout={current} />
        </button>
      )}
    >
      {(close) => (
        <div className="layout-picker">
          <span className="layout-title">{t('layout.title')}</span>
          <div className="layout-options">
            {LAYOUTS.map((l) => (
              <button
                key={l.id}
                className={`layout-option ${l.id === current.id ? 'selected' : ''}`}
                title={t(`layout.names.${l.id}`)}
                aria-label={t(`layout.names.${l.id}`)}
                onClick={() => {
                  onChange(l.id);
                  close();
                }}
              >
                <Layout_Icon layout={l} />
              </button>
            ))}
          </div>
        </div>
      )}
    </Popover>
  );
};

export default Layout_Picker;
