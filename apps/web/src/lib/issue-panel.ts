import { createContext } from 'react';

/** Set while the address is an issue: the issue to show in the side panel, and the page behind it. */
export const IssuePanelContext = createContext<{ identifier: string; backTo: string } | null>(null);
