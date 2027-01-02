import useAppStore from '@/store/appStore';
import Modal from '../Modals/Modal';
import AboutSettings from './AboutSettings';
import BackupSettings from './BackupSettings';
import CloudSettings from './CloudSettings';
import DiscountSettings from './DiscountSettings';
import GeneralSettings from './GeneralSettings';
import TaxSettings from './TaxSettings';
import type { ComponentType } from 'react';
import type { SettingsTab } from '@/types';

const TABS: { key: SettingsTab; label: string; Panel: ComponentType }[] = [
  { key: 'general', label: 'Загальні', Panel: GeneralSettings },
  { key: 'discounts', label: 'Знижки', Panel: DiscountSettings },
  { key: 'taxes', label: 'Податки', Panel: TaxSettings },
  { key: 'cloud', label: 'Хмара', Panel: CloudSettings },
  { key: 'backups', label: 'Резервні копії', Panel: BackupSettings },
  { key: 'about', label: 'Що нового', Panel: AboutSettings },
];

function SettingsModal() {
  const isOpen = useAppStore((s) => s.modals.settings);
  const closeModal = useAppStore((s) => s.closeModal);
  const openSettings = useAppStore((s) => s.openSettings);
  const tab = useAppStore((s) => s.settingsTab);
  const cloudFailed = useAppStore((s) => s.syncStatus?.state === 'error');
  const Panel = TABS.find(({ key }) => key === tab)?.Panel ?? GeneralSettings;

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => closeModal('settings')}
      title="Налаштування"
      size="lg"
      alignTop
    >
      <div className="flex items-start gap-6">
        <nav className="w-44 flex-shrink-0 sticky top-0 space-y-1">
          {TABS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              onClick={() => openSettings(key)}
              className={`w-full flex items-center px-3 py-2 rounded-lg text-sm font-medium text-left transition-colors ${
                key === tab ? 'bg-blue-50 text-blue-700' : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              {label}
              {key === 'cloud' && cloudFailed && (
                <span className="ml-auto w-2 h-2 rounded-full bg-red-500" />
              )}
            </button>
          ))}
        </nav>
        <div className="flex-1 min-w-0">
          <Panel key={tab} />
        </div>
      </div>
    </Modal>
  );
}

export default SettingsModal;
