import { createContext } from 'react';

/** Opens a sent message's editor from outside its row (a stopped reply's Edit message). Taken once, so Cancel stays cancelled when the row scrolls back. */
export const EditRequestContext = createContext<{ messageId: string; taken: () => void } | null>(null);
