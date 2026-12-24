import React, { useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import {
    AUTO_PRINT_CHANGE_EVENT,
    isSellerAutoPrintEnabled,
    setSellerAutoPrintEnabled,
} from '../utils/autoPrintPrefs';

/**
 * Per-device Auto-Print toggle for Seller PCs.
 * Stored in localStorage so counter PCs can keep it ON while phones stay OFF.
 */
const SellerAutoPrintToggle = ({ compact = false, className = '' }) => {
    const [enabled, setEnabled] = useState(() => isSellerAutoPrintEnabled());

    useEffect(() => {
        const sync = () => setEnabled(isSellerAutoPrintEnabled());
        window.addEventListener(AUTO_PRINT_CHANGE_EVENT, sync);
        window.addEventListener('storage', sync);
        return () => {
            window.removeEventListener(AUTO_PRINT_CHANGE_EVENT, sync);
            window.removeEventListener('storage', sync);
        };
    }, []);

    const handleToggle = () => {
        const next = setSellerAutoPrintEnabled(!enabled);
        setEnabled(next);
        if (next) {
            toast.success('Auto-Print ON for this device. New orders will print automatically.');
        } else {
            toast.info('Auto-Print OFF for this device.');
        }
    };

    return (
        <button
            type="button"
            onClick={handleToggle}
            aria-pressed={enabled}
            title={
                enabled
                    ? 'Auto-Print is ON on this device (click to turn OFF)'
                    : 'Auto-Print is OFF on this device (click to turn ON)'
            }
            className={cn(
                'inline-flex items-center gap-1.5 rounded-xl border font-bold transition-all select-none cursor-pointer',
                compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 sm:px-4 sm:py-2.5 text-xs sm:text-sm',
                enabled
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 shadow-sm'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50',
                className,
            )}
        >
            <Printer className={cn('h-3.5 w-3.5 sm:h-4 sm:w-4', enabled && 'text-emerald-600')} />
            <span className={compact ? 'hidden sm:inline' : ''}>
                Auto-Print: {enabled ? 'ON' : 'OFF'}
            </span>
        </button>
    );
};

export default SellerAutoPrintToggle;
