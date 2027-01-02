import React, { useEffect } from 'react';
import { ArrowLeft } from 'lucide-react';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  /** auto: as wide as its content, never narrower than sm — for a form whose button row sets the width. */
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'auto';
  /** Shows a back arrow next to the title — for modals reached from another one. */
  onBack?: () => void;
  backTitle?: string;
  /** Keeps the top in place while the height follows the content, for a modal with tabs. */
  alignTop?: boolean;
}

/**
 * Base modal component with overlay
 */
function Modal({
  isOpen,
  onClose,
  title,
  children,
  size = 'md',
  onBack,
  backTitle = 'Назад до списку учнів',
  alignTop = false,
}: ModalProps) {
  // Close on Escape key
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    if (isOpen) {
      document.addEventListener('keydown', handleEscape);
      return () => document.removeEventListener('keydown', handleEscape);
    }
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const sizeClasses: Record<string, string> = {
    sm: 'w-full max-w-md',
    md: 'w-full max-w-2xl',
    lg: 'w-full max-w-4xl',
    xl: 'w-full max-w-6xl',
    auto: 'w-auto min-w-[28rem] max-w-2xl',
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-center bg-black bg-opacity-50 ${alignTop ? 'items-start pt-[10vh]' : 'items-center'}`}
      onClick={onClose}
    >
      <div
        className={`bg-white rounded-lg shadow-xl ${sizeClasses[size]} mx-4 ${alignTop ? 'max-h-[80vh]' : 'max-h-[90vh]'} flex flex-col`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-gray-200">
          <div className="flex items-center gap-3 min-w-0">
            {onBack && (
              <button
                onClick={onBack}
                title={backTitle}
                className="text-gray-400 hover:text-gray-600 w-8 h-8 flex items-center justify-center rounded hover:bg-gray-100 flex-shrink-0"
              >
                <ArrowLeft size={20} />
              </button>
            )}
            <h2 className="text-2xl font-bold text-gray-800 truncate">{title}</h2>
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 text-2xl font-bold w-8 h-8 flex items-center justify-center"
          >
            ×
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">{children}</div>
      </div>
    </div>
  );
}

export default Modal;
