import type { Note } from '../../../common/models/workflow';
import type { RootState } from '../../store';
import type { NotesState } from './notesSlice';
import { createSelector } from '@reduxjs/toolkit';
import { useMemo } from 'react';
import { useSelector } from 'react-redux';

export const getNotesState = (state: RootState): NotesState => state.notes;

export const selectEffectiveNotes = createSelector(
  [getNotesState, (state: RootState) => state.compare?.isCompareView, (state: RootState) => state.compare?.notes],
  (notesState, isCompareView, compareNotes): Record<string, Note> => {
    if (!isCompareView || !compareNotes) {
      return notesState.notes;
    }
    let merged: Record<string, Note> | undefined;
    for (const [id, entry] of Object.entries(compareNotes)) {
      if (entry.status === 'removed' && entry.before && !notesState.notes[id]) {
        if (!merged) {
          merged = { ...notesState.notes };
        }
        merged[id] = entry.before;
      }
    }
    return merged ?? notesState.notes;
  }
);

export const useNotes = () => useSelector(selectEffectiveNotes);

export const useDraftNotes = () => useSelector((state: RootState) => getNotesState(state).notes);

export const useNote = (id: string) => useSelector(useMemo(() => createSelector(selectEffectiveNotes, (notes) => notes[id]), [id]));

export const useIsNotesDirty = () => useSelector(createSelector(getNotesState, (state: NotesState) => state.isDirty));

export const useNotesChangeCount = () => useSelector(createSelector(getNotesState, (state: NotesState) => state.changeCount));
