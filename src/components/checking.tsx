import React from 'react';
import { Box, Text, useInput } from 'ink';
import { sanitizeForTerminal } from '../utils.js';

/** Shown while the site is asked whether it accepts the crawl's credentials. */
export const Checking: React.FC<{ host: string; details: string; onCancel: () => void }> = ({ host, details, onCancel }) => {
  useInput((_input, key) => {
    if (key.escape) onCancel();
  });
  return (
    <Box width="100%" height="100%" flexDirection="column" alignItems="center" justifyContent="center">
      <Text>Checking access to {sanitizeForTerminal(host)}…</Text>
      <Text color="gray">{sanitizeForTerminal(details)}</Text>
      <Text color="gray">Esc: Cancel</Text>
    </Box>
  );
};
