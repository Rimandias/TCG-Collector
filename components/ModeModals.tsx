import React, { useState } from 'react';

export type AppMode = 'full' | 'standard';

const MODE_INFO: Record<AppMode, { title: string; text: string }> = {
  full: {
    title: 'Full Mode',
    text: 'Este é o modo completo do app para colecionadores e jogadores que levam a sério o hobby, neste modo é possível colocar a quantidade de cópias de cada carta que você possui, a qualidade (NM, SP, MP, HP ou D) e até mesmo o idioma da carta além de colocar o valor da sua carta. Esse modo é essencial para quem quer fazer uso das Trocas deste aplicativo. Se quiser saber mais sobre as Trocas e como ela funciona clique no botão de ajuda na aba de Trocas.',
  },
  standard: {
    title: 'Standard Mode',
    text: 'Esse modo é para aqueles que querem apenas registrar e acompanhar as cartas de sua coleção, sem se preocupar com quantidade, qualidade (NM, SP, MP, HP e D) nem com preço e não vai utilizar o modo de Trocas de forma automática.',
  },
};

const hiddenKey = (mode: AppMode) => `hideModeInfo:${mode}`;
// Preferência por aparelho (localStorage); try/catch porque o storage pode estar bloqueado.
export const isModeInfoHidden = (mode: AppMode): boolean => {
  try { return localStorage.getItem(hiddenKey(mode)) === '1'; } catch { return false; }
};

const Overlay: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="fixed inset-0 z-[110] bg-black/40 flex items-center justify-center px-6">
    <div className="bg-white rounded-2xl shadow-xl px-6 py-5 flex flex-col gap-3 max-w-sm w-full">{children}</div>
  </div>
);

export const ModeInfoModal: React.FC<{ mode: AppMode; onClose: () => void }> = ({ mode, onClose }) => {
  const [dontShow, setDontShow] = useState(false);
  const close = () => {
    if (dontShow) { try { localStorage.setItem(hiddenKey(mode), '1'); } catch { /* sem storage: pergunta de novo da próxima vez */ } }
    onClose();
  };
  return (
    <Overlay>
      <h3 className="text-base font-semibold text-slate-800">{MODE_INFO[mode].title}</h3>
      <p className="text-xs text-slate-500 leading-relaxed">{MODE_INFO[mode].text}</p>
      <label className="flex items-center gap-2 text-xs text-slate-500 cursor-pointer">
        <input type="checkbox" checked={dontShow} onChange={(e) => setDontShow(e.target.checked)} className="w-4 h-4" />
        Não mostrar novamente
      </label>
      <button onClick={close} className="w-full py-2.5 bg-[#616895] text-white text-sm rounded-md">Entendi</button>
    </Overlay>
  );
};

export const ConfirmRemoveModal: React.FC<{ copies: number; onConfirm: () => void; onCancel: () => void }> = ({ copies, onConfirm, onCancel }) => (
  <Overlay>
    <h3 className="text-base font-semibold text-slate-800">Remover carta?</h3>
    <p className="text-xs text-slate-500 leading-relaxed">
      Você possui {copies} cópias desta carta. Se desmarcá-la, todas as cópias também serão excluídas.
    </p>
    <div className="flex gap-2">
      <button onClick={onCancel} className="flex-1 py-2.5 border border-slate-200 text-slate-500 text-sm rounded-md">Cancelar</button>
      <button onClick={onConfirm} className="flex-1 py-2.5 bg-[#616895] text-white text-sm rounded-md">OK</button>
    </div>
  </Overlay>
);
