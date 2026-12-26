import { useCallback } from 'react';
import { useLocalStorage } from '../hooks.js';
import { promptRepository } from '../db/repository.js';
import { isIndexedDBSupported } from '../db/index.js';

export function useModels({ toast, prompts = [], setPrompts, modelFilter, setModelFilter }) {
  const [modelColors, setModelColors] = useLocalStorage('pk_model_colors', {
    'GPT-4':   '#EBA328', // Golden
    'GPT-3.5': '#EDD8DF', // Cream
    'Claude':  '#AB6937', // Rust
    'Gemini':  '#E8C2B3', // Rose
    'Llama':   '#1E4445', // Teal
    'Mistral': '#233436', // Slate
    'DeepSeek': '#3B82F6',
  });

  const addModel = useCallback((name) => {
    if (!name || modelColors[name]) return;
    setModelColors(prev => ({ ...prev, [name]: '#cccccc' }));
    if (toast) toast(`Model "${name}" added`, 'violet');
  }, [modelColors, setModelColors, toast]);

  const updateModelColor = useCallback((model, color) => {
    setModelColors(prev => ({ ...prev, [model]: color }));
  }, [setModelColors]);

  const persistPromptUpdates = useCallback((changed) => {
    if (!isIndexedDBSupported()) return;
    changed.forEach(p => promptRepository.save(p).catch(console.warn));
  }, []);

  const renameModel = useCallback((oldName, newName) => {
    if (!newName || modelColors[newName] || oldName === newName) return;
    setModelColors(prev => {
      const next = { ...prev, [newName]: prev[oldName] };
      delete next[oldName];
      return next;
    });
    const changed = (prompts || [])
      .filter(p => p.model === oldName)
      .map(p => ({ ...p, model: newName }));
    if (setPrompts && changed.length > 0) {
      setPrompts(prev => prev.map(p => p.model === oldName ? { ...p, model: newName } : p));
      persistPromptUpdates(changed);
    }
    if (modelFilter === oldName && setModelFilter) setModelFilter(newName);
    if (toast) toast(`Model renamed to "${newName}"`, 'violet');
  }, [modelColors, modelFilter, setModelColors, prompts, setPrompts, setModelFilter, toast, persistPromptUpdates]);

  const deleteModel = useCallback((model) => {
    setModelColors(prev => {
      const next = { ...prev };
      delete next[model];
      return next;
    });
    const changed = (prompts || [])
      .filter(p => p.model === model)
      .map(p => ({ ...p, model: 'Any' }));
    if (setPrompts && changed.length > 0) {
      setPrompts(prev => prev.map(p => p.model === model ? { ...p, model: 'Any' } : p));
      persistPromptUpdates(changed);
    }
    if (modelFilter === model && setModelFilter) setModelFilter('All');
    if (toast) toast(`Model "${model}" removed`, 'danger');
  }, [modelFilter, setModelColors, prompts, setPrompts, setModelFilter, toast, persistPromptUpdates]);

  return {
    modelColors,
    setModelColors,
    addModel,
    updateModelColor,
    renameModel,
    deleteModel
  };
}
