
import React from 'react';
import { SetTierStats, TIER_COLOR_CLASSES } from '../setProgress';

interface SetProgressBarProps {
  // null = ainda calculando (ex: regular/secreta prontos mas variantFlagsByCardId ainda
  // carregando) - mostra um esqueleto em vez de piscar 0% e depois pular pro valor real.
  stats: SetTierStats | null;
  size?: 'sm' | 'md';
  // Esconde o número percentual embaixo da barra - usado nos lugares muito compactos (grade
  // de eras, mini-tiles) onde não há espaço pra também mostrar o texto sem espremer o resto.
  hideLabel?: boolean;
  // Quando informado, mostra só a barra daquele tier (cor e % próprias) em vez das 3 camadas
  // sobrepostas.
  tier?: 'base' | 'complete' | 'master';
}

const TIER_SINGLE = {
  base: { fill: 'regularPercent', total: 'regularTotal', bar: 'bg-[var(--color-base)]', text: 'text-[var(--color-base)]' },
  complete: { fill: 'secretPercent', total: 'secretTotal', bar: 'bg-[var(--color-complete)]', text: 'text-[var(--color-complete)]' },
  master: { fill: 'variationPercent', total: 'variationTotal', bar: 'bg-[var(--color-master)]', text: 'text-[var(--color-master)]' },
} as const;

const SetProgressBar: React.FC<SetProgressBarProps> = ({ stats, size = 'md', hideLabel = false, tier }) => {
  const height = size === 'sm' ? 'h-1.5' : 'h-2';

  if (!stats) {
    return (
      <div className={`w-full ${height} bg-slate-100 rounded-full overflow-hidden`}>
        <div className={`h-full w-1/4 bg-slate-200 animate-pulse`} />
      </div>
    );
  }

  if (tier) {
    const t = TIER_SINGLE[tier];
    // Complete set = o set inteiro (regulares + secretas), não só as secretas; sem secretas
    // isso dá igual ao Base set.
    const complete = tier === 'complete';
    const total = complete ? stats.regularTotal + stats.secretTotal : stats[t.total];
    const percent = complete
      ? total > 0 ? ((stats.regularOwned + stats.secretOwned) / total) * 100 : 0
      : stats[t.fill];
    return (
      <div className="w-full space-y-1">
        <div className={`relative w-full ${height} bg-slate-100 rounded-full overflow-hidden`}>
          <div
            className={`absolute inset-y-0 left-0 rounded-full ${t.bar} transition-all duration-700`}
            style={{ width: `${total > 0 ? percent : 0}%` }}
          />
        </div>
        {!hideLabel && (
          <p className={`text-[10px] uppercase tracking-widest font-semibold ${t.text}`}>
            {Math.round(percent)}%
          </p>
        )}
      </div>
    );
  }

  const colors = TIER_COLOR_CLASSES[stats.tierColor];

  // regularPercent/secretPercent nascem 100% quando o total daquela camada é 0 (ver
  // buildStats em setProgress.ts) - vacuamente completo pra fins de pontuação/cor (ex: um
  // set sem nenhuma rara secreta não tem uma fase "Complete Set" própria pra travar a cor em
  // azul). Mas pintar essa camada a 100% de largura na barra visual cobriria por completo a
  // camada de baixo mesmo quando ela está longe de completa (ex: base incompleta com o set
  // não tendo secretas - a faixa azul "vazia" tapava o verde por baixo inteiro). Por isso a
  // LARGURA visual de cada camada é 0 quando o total dela é 0, mesmo a % de pontuação sendo
  // 100 - só a cor/número usam o valor de pontuação de verdade.
  const regularFill = stats.regularTotal > 0 ? stats.regularPercent : 0;
  const secretFill = stats.secretTotal > 0 ? stats.secretPercent : 0;
  const variationFill = stats.variationTotal > 0 ? stats.variationPercent : 0;

  return (
    <div className="w-full space-y-1">
      {/* 3 camadas sobrepostas na mesma trilha (não lado a lado) - cada uma vai de 0 a 100%
          da sua própria fase. Como a fase só avança depois da anterior completar, a de cima
          sempre "cobre" a de baixo por igual ou menos, deixando a cor anterior aparecer por
          trás na parte que a de cima ainda não preencheu (ex: na fase azul, o verde por baixo
          sempre está com 100% de largura). Ordem no DOM = ordem de empilhamento (a última
          pintada por cima). */}
      <div className={`relative w-full ${height} bg-slate-100 rounded-full overflow-hidden`}>
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-[var(--color-base)] transition-all duration-700"
          style={{ width: `${regularFill}%` }}
        />
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-[var(--color-complete)] transition-all duration-700"
          style={{ width: `${secretFill}%` }}
        />
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-[var(--color-master)] transition-all duration-700"
          style={{ width: `${variationFill}%` }}
        />
      </div>
      {!hideLabel && (
        <p className={`text-[10px] uppercase tracking-widest font-semibold ${colors.text}`}>
          {Math.round(stats.totalPercent)}%
        </p>
      )}
    </div>
  );
};

export default SetProgressBar;
