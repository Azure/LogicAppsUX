import type * as React from 'react';
import { Add12Filled, EditFilled, Subtract12Filled } from '@fluentui/react-icons';

export type ActiveCompareStatus = 'added' | 'modified' | 'removed';

export interface CompareStatusIconProps {
  status: ActiveCompareStatus;
  size?: number;
}

export const CompareStatusIcon: React.FC<CompareStatusIconProps> = ({ status, size = 12 }) => {
  switch (status) {
    case 'added':
      return <Add12Filled style={{ width: size, height: size }} aria-hidden="true" data-compare-icon="add" />;
    case 'modified':
      return <EditFilled fontSize={size} aria-hidden="true" data-compare-icon="edit" />;
    case 'removed':
      return <Subtract12Filled style={{ width: size, height: size }} aria-hidden="true" data-compare-icon="subtract" />;
  }
};
