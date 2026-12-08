
import { User, UserCardData, Card, CardCondition, VARIATION_TYPES, ConditionDetails, LanguageDetails } from './types';

// A persistência de dados do usuário (coleção, trocas, wishlist) vive no backend
// (ver auth.ts: fetchCurrentUser / persistUser). Este arquivo só contém helpers puros
// de leitura/transformação do estado do usuário em memória.

// Serializa deterministicamente pra comparação (ordena chaves de objeto recursivamente) -
// mesma lógica usada no servidor (userStore.ts) pra decidir o que escrever de fato; aqui
// decide o que sequer PRECISA ser enviado. Sem isso, a mesma `variations` com as chaves
// montadas em ordem diferente (mas conteúdo igual) seria vista como "mudou" por engano -
// nunca o oposto (conteúdo genuinamente diferente sempre serializa diferente), então o pior
// caso de um bug aqui é mandar uma carta que não precisava, nunca deixar de mandar uma que
// mudou de verdade.
const stableStringify = (value: any): string => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};

export interface CardsDiff {
  changed: Record<string, UserCardData>;
  removed: string[];
}

// Calcula o que mudou em `current.ownedCards` desde `baseline` (o último estado confirmado
// como salvo no servidor - ver lastSyncedCardsRef em App.tsx) - só isso precisa ser enviado
// no próximo salvamento, em vez da coleção inteira. `changed` sempre traz o valor final de
// cada carta (nunca um delta tipo "+1"), então reenviar o mesmo diff duas vezes (retry depois
// de uma resposta perdida) é seguro - nunca duplica quantidade.
export const computeCardsDiff = (
  baseline: Record<string, UserCardData>,
  current: Record<string, UserCardData>
): CardsDiff => {
  const changed: Record<string, UserCardData> = {};
  for (const cardId of Object.keys(current)) {
    const before = baseline[cardId];
    if (!before || stableStringify(before) !== stableStringify(current[cardId])) {
      changed[cardId] = current[cardId];
    }
  }
  const removed = Object.keys(baseline).filter(cardId => !(cardId in current));
  return { changed, removed };
};

export const getCardTotalQuantity = (variations: Record<string, any>): number => {
  if (!variations) return 0;
  let total = 0;
  for (const key in variations) {
    const val = variations[key];
    if (typeof val === 'number') {
      // Old format: e.g. { NM: 2, SP: 1 }
      total += val;
    } else if (val && typeof val === 'object') {
      // New format: e.g. { "Foil": { NM: { quantity: 1, price: "10" } } }
      for (const subKey in val) {
        const subVal = val[subKey];
        if (subVal && typeof subVal === 'object' && 'quantity' in subVal) {
          total += (subVal.quantity || 0);
        } else if (typeof subVal === 'number') {
          total += subVal;
        }
      }
    }
  }
  return total;
};

export const emptyConditionRecord = (): Record<CardCondition, ConditionDetails> => ({
  [CardCondition.NM]: { quantity: 0, price: '' },
  [CardCondition.SP]: { quantity: 0, price: '' },
  [CardCondition.MP]: { quantity: 0, price: '' },
  [CardCondition.HP]: { quantity: 0, price: '' },
  [CardCondition.D]: { quantity: 0, price: '' },
});

// Valida/copia o detalhamento por idioma de uma condição, descartando entradas
// inválidas ou com quantidade zerada.
const normalizeLanguages = (raw: any): Record<string, LanguageDetails> | undefined => {
  if (!raw || typeof raw !== 'object') return undefined;
  const languages: Record<string, LanguageDetails> = {};
  for (const [code, details] of Object.entries<any>(raw)) {
    const quantity = typeof details?.quantity === 'number' ? details.quantity : 0;
    if (quantity > 0) {
      languages[code] = { quantity, price: details?.price !== undefined ? String(details.price) : '' };
    }
  }
  return Object.keys(languages).length > 0 ? languages : undefined;
};

// `flags` é opcional: quando informado (a carta já foi consultada e a API confirma quais
// variações ela tem), também semeia qualquer variação dinâmica extra além dos 6 tipos-base
// (ex: "Friend Ball", "Energy") - sem isso, um componente que edita `normalized[variation]`
// diretamente pra um nome dinâmico (vindo de getDefaultVariationType ou da lista de variações
// visíveis) quebraria em runtime por indexar uma chave nunca semeada. Sem flags, comportamento
// idêntico a antes (só os 6 tipos-base).
export const getNormalizedVariations = (
  variations: Record<string, any>,
  flags?: Record<string, boolean> | null
): Record<string, Record<CardCondition, ConditionDetails>> => {
  const normalized: Record<string, Record<CardCondition, ConditionDetails>> = {};

  // Initialize defaults
  getCardVariationTypes(flags).forEach(v => {
    normalized[v] = emptyConditionRecord();
  });

  if (!variations) return normalized;

  const keys = Object.keys(variations);
  if (keys.length === 0) return normalized;

  // Detect format
  const firstKey = keys[0];
  const firstVal = variations[firstKey];

  if (typeof firstVal === 'number') {
    // Old format: e.g. { NM: 2, SP: 1 }
    // Migrate values to 'Foil'
    Object.entries(variations).forEach(([cond, qty]) => {
      const condition = cond as CardCondition;
      if (Object.values(CardCondition).includes(condition) && typeof qty === 'number') {
        normalized['Foil'][condition] = { quantity: qty, price: '' };
      }
    });
  } else {
    // New format: merge values
    Object.entries(variations).forEach(([varType, conditionsObj]) => {
      if (conditionsObj && typeof conditionsObj === 'object') {
        normalized[varType] = normalized[varType] || emptyConditionRecord();
        Object.entries(conditionsObj).forEach(([cond, details]) => {
          const condition = cond as CardCondition;
          if (Object.values(CardCondition).includes(condition)) {
            if (details && typeof details === 'object') {
              normalized[varType][condition] = {
                quantity: typeof (details as any).quantity === 'number' ? (details as any).quantity : 0,
                price: (details as any).price !== undefined ? String((details as any).price) : '',
                languages: normalizeLanguages((details as any).languages),
              };
            } else if (typeof details === 'number') {
              normalized[varType][condition] = {
                quantity: details,
                price: ''
              };
            }
          }
        });
      }
    });
  }

  return normalized;
};

export const getVariationSubtotal = (variationData: Record<CardCondition, ConditionDetails>): number => {
  return Object.values(variationData).reduce((sum, cond) => sum + (cond.quantity || 0), 0);
};

// Combina duas ConditionDetails (mesma condição, variações diferentes) sem perder nenhuma
// unidade: se qualquer um dos dois lados já tem detalhamento por idioma, tudo vira idioma
// (o lado sem detalhamento entra como idioma "" / "não especificado", mesma convenção usada
// em languageLabel), somando quantidades por código de idioma. Sem idiomas dos dois lados,
// só soma quantity e mantém o primeiro preço não-vazio.
const mergeConditionDetails = (target: ConditionDetails, source: ConditionDetails): ConditionDetails => {
  if (!source || (source.quantity || 0) === 0) return target;
  if (!source.languages && !target.languages) {
    return { quantity: (target.quantity || 0) + source.quantity, price: target.price || source.price };
  }
  const languages: Record<string, LanguageDetails> = { ...(target.languages || (target.quantity > 0 ? { '': { quantity: target.quantity, price: target.price || '' } } : {})) };
  const sourceLanguages = source.languages || { '': { quantity: source.quantity, price: source.price || '' } };
  for (const [code, lang] of Object.entries(sourceLanguages)) {
    const existing = languages[code];
    languages[code] = existing ? { quantity: existing.quantity + lang.quantity, price: existing.price || lang.price } : lang;
  }
  return { quantity: Object.values(languages).reduce((sum, l) => sum + (l.quantity || 0), 0), price: '', languages };
};

// Migra quantidade/preço de variações que a TCGdex confirma que a carta NÃO tem
// (flags[tipo] === false, ex: "Pokeball" registrada manualmente numa carta que nunca teve
// essa variação, de antes da detecção via API existir) para uma variação que a carta
// realmente tem - nenhuma unidade contada pelo usuário é perdida, só reclassificada. Só
// migra o que a API confirma explicitamente que não existe (chave ausente em `flags`
// continua tratada como "sem informação", nunca migrada).
export const reconcileVariationsWithApiFlags = (
  variations: Record<string, any>,
  flags: Record<string, boolean> | undefined | null
): { variations: Record<string, Record<CardCondition, ConditionDetails>>; migrated: boolean } => {
  const normalized = getNormalizedVariations(variations, flags);
  if (!flags || Object.keys(flags).length === 0) return { variations: normalized, migrated: false };

  const invalidTypes = VARIATION_TYPES.filter(v => flags[v] === false && getVariationSubtotal(normalized[v]) > 0);
  if (invalidTypes.length === 0) return { variations: normalized, migrated: false };

  // validTarget pode ser uma variação dinâmica (ex: uma carta só com reverse "Friend Ball",
  // sem nenhum dos 6 tipos-base) - já semeada em `normalized` acima (flags passado pra
  // getNormalizedVariations), então sempre existe aqui.
  const validTarget = getDefaultVariationType(flags);
  const result: Record<string, Record<CardCondition, ConditionDetails>> = { ...normalized, [validTarget]: { ...normalized[validTarget] } };

  for (const invalidType of invalidTypes) {
    const source = normalized[invalidType];
    for (const condition of Object.values(CardCondition)) {
      result[validTarget][condition] = mergeConditionDetails(result[validTarget][condition], source[condition]);
    }
    result[invalidType] = emptyConditionRecord();
  }

  return { variations: result, migrated: true };
};

// A API não se limita mais aos 6 tipos fixos de VARIATION_TYPES: sets recentes têm cartas com
// vários padrões de foil nomeados (Friend Ball, Love Ball, Energy, etc, além de Pokeball/
// Master Ball) que a TCGdex reporta por carta (server: extractVariantFlags). `flags` já vem
// com uma chave por variação que a carta realmente tem (dinâmico) - essas 3 funções são o
// ponto único de leitura desse formato, usadas em vez de indexar VARIATION_TYPES direto
// sempre que uma variação pode ser dinâmica.

// Lista de variações "candidatas" pra uma carta específica - sempre inclui os 6 tipos-base
// (mesmo os que a API confirma que não existem, pra não esconder dado antigo já gravado
// numa dessas variações) + qualquer variação dinâmica extra que a API confirma que a carta
// tem. Sem flags (API fora do ar / carta ainda não consultada), cai só pros 6 tipos-base,
// igual sempre foi.
export const getCardVariationTypes = (flags: Record<string, boolean> | undefined | null): string[] => {
  if (!flags || Object.keys(flags).length === 0) return VARIATION_TYPES;
  const extra = Object.keys(flags).filter(v => flags[v] === true && !VARIATION_TYPES.includes(v));
  return [...VARIATION_TYPES, ...extra];
};

// Variações que a API confirma que a carta REALMENTE tem (flags[v] === true), base + dinâmicas
// - diferente de getCardVariationTypes acima, aqui não entra nenhum tipo-base "por segurança",
// só o que é de fato colecionável pra essa carta. Usado pra contar % de progresso e montar a
// visão Master Set (nunca pra decidir se esconde dado já gravado - isso é getCardVariationTypes).
export const getConfirmedVariationTypes = (flags: Record<string, boolean> | undefined | null): string[] =>
  flags ? Object.keys(flags).filter(v => flags[v] === true) : [];

// Lê o registro de uma variação específica de um resultado de getNormalizedVariations sem
// nunca retornar undefined - protege contra crash quando o nome da variação vem de uma fonte
// externa (flags da API) que pode apontar pra uma variação dinâmica ainda não semeada nesse
// resultado (ex: carta com uma variação nomeada tipo "Energy" mas 0 unidades registradas).
// Nunca escreve no objeto original - só serve pra leitura.
export const getVariationSlot = (
  normalized: Record<string, Record<CardCondition, ConditionDetails>>,
  variation: string
): Record<CardCondition, ConditionDetails> => normalized[variation] || emptyConditionRecord();

// Garante que `normalized[variation]` existe antes de escrever nela - mesmo motivo do
// getVariationSlot acima, mas pra quando o código vai MODIFICAR aquela variação (ex: registrar
// a 1ª cópia de uma carta cuja única variação é "Friend Ball"). Diferente do getVariationSlot,
// esse aqui semeia (muta) `normalized` de verdade, então escritas subsequentes na mesma
// variação não precisam chamar de novo.
export const ensureVariationSlot = (
  normalized: Record<string, Record<CardCondition, ConditionDetails>>,
  variation: string
): Record<CardCondition, ConditionDetails> => {
  if (!normalized[variation]) normalized[variation] = emptyConditionRecord();
  return normalized[variation];
};

// Qual variação usar quando o app precisa escolher uma sozinho (toque rápido pra marcar
// como possuída, +/- na grade) - nunca deve ser sempre "Standard": várias cartas (promos,
// Pokeball/Master Ball/Friend Ball exclusivas, etc.) não têm Standard de verdade. Prioriza
// Standard se a carta realmente tem essa variação; senão, a primeira variação real seguindo a
// ordem de VARIATION_TYPES; senão, a primeira variação dinâmica que a carta tem (ex: uma carta
// só com reverse "Energy"/"Friend Ball", sem nenhum dos 6 tipos-base); se não houver nenhum
// dado de variação (flags vazio - API fora do ar ou carta ainda não consultada), mantém o
// comportamento antigo (Standard) por segurança.
export const getDefaultVariationType = (flags: Record<string, boolean> | undefined | null): string => {
  if (!flags || Object.keys(flags).length === 0) return 'Standard';
  const available = getCardVariationTypes(flags).find(v => flags[v] === true);
  return available || 'Standard';
};

// Ajusta a quantidade de um idioma específico dentro de uma condição, recalculando
// o agregado (quantity/price) usado pelo resto do app (trocas, estatísticas, etc.).
// delta pode ser negativo (para diminuir). Quando price é informado, atualiza o
// preço daquele idioma específico.
export const adjustLanguageQuantity = (
  details: ConditionDetails,
  languageCode: string,
  delta: number,
  price?: string
): ConditionDetails => {
  const languages: Record<string, LanguageDetails> = { ...(details.languages || {}) };
  const current = languages[languageCode] || { quantity: 0, price: '' };
  const nextQuantity = Math.max(0, (current.quantity || 0) + delta);
  const nextPrice = price !== undefined ? price : current.price;
  if (nextQuantity <= 0) {
    delete languages[languageCode];
  } else {
    languages[languageCode] = { quantity: nextQuantity, price: nextPrice };
  }
  const hasLanguages = Object.keys(languages).length > 0;
  const quantity = hasLanguages
    ? Object.values(languages).reduce((sum, l) => sum + (l.quantity || 0), 0)
    : 0;
  return {
    quantity,
    price: hasLanguages ? '' : '',
    languages: hasLanguages ? languages : undefined,
  };
};

// Define diretamente o preço de um idioma já existente numa condição.
export const setLanguagePrice = (details: ConditionDetails, languageCode: string, price: string): ConditionDetails => {
  const languages: Record<string, LanguageDetails> = { ...(details.languages || {}) };
  const current = languages[languageCode];
  if (!current) return details;
  languages[languageCode] = { ...current, price };
  return { ...details, languages };
};

// Troca o código de idioma de uma linha já registrada (ex.: usuário corrige de BR
// para PTEN). Se o novo código já existir, funde as quantidades.
export const renameLanguageEntry = (details: ConditionDetails, oldCode: string, newCode: string): ConditionDetails => {
  if (oldCode === newCode) return details;
  const languages: Record<string, LanguageDetails> = { ...(details.languages || {}) };
  const current = languages[oldCode];
  if (!current) return details;
  delete languages[oldCode];
  const existing = languages[newCode];
  languages[newCode] = existing
    ? { quantity: existing.quantity + current.quantity, price: existing.price || current.price }
    : current;
  return { ...details, languages };
};

export const getInitialCardData = (cardId: string): UserCardData => {
  const variations: Record<string, any> = {};
  VARIATION_TYPES.forEach(v => {
    variations[v] = {
      [CardCondition.NM]: { quantity: 0, price: '' },
      [CardCondition.SP]: { quantity: 0, price: '' },
      [CardCondition.MP]: { quantity: 0, price: '' },
      [CardCondition.HP]: { quantity: 0, price: '' },
      [CardCondition.D]: { quantity: 0, price: '' },
    };
  });
  return {
    cardId,
    isOwned: false,
    isForTrade: false,
    variations
  };
};

// Standard é o padrão: só 'full' explícito sai dele.
export const isStandardMode = (user: User): boolean => user.appMode !== 'full';

export const updateCardStatus = (user: User, cardId: string, updates: Partial<UserCardData>): User => {
  const current = user.ownedCards[cardId] || getInitialCardData(cardId);
  const updatedCard = { ...current, ...updates };
  
  // Auto-set isOwned if any variation count > 0, otherwise reset owned and trade flags
  const totalQty = getCardTotalQuantity(updatedCard.variations);
  if (totalQty > 0) {
    updatedCard.isOwned = true;
  } else {
    updatedCard.isOwned = false;
    updatedCard.isForTrade = false;
  }

  const newUser = {
    ...user,
    ownedCards: {
      ...user.ownedCards,
      [cardId]: updatedCard
    }
  };
  return newUser;
};

// Preço digitado pelo usuário (CardModal, +Info) aceita vírgula decimal, padrão BR - "0,10"
// (10 centavos), não "0.10". parseFloat só entende ponto e trunca silenciosamente no primeiro
// caractere inválido (parseFloat("0,10") === 0, não 0.10), então normaliza antes de converter.
// Bug real encontrado: preços com vírgula apareciam como R$0,00 em qualquer lugar que somasse/
// exibisse o valor numérico (valor estimado da coleção, Pasta de Repetidas).
export const parseUserPrice = (raw: unknown): number => {
  if (typeof raw !== 'string' || raw.trim() === '') return NaN;
  return parseFloat(raw.trim().replace(',', '.'));
};

// Valor estimado de uma carta = soma de (quantidade * preço) que o próprio usuário
// preencheu em cada combinação de variação/condição. Não usa nenhum preço de mercado externo.
export const getCardEstimatedValue = (variations: Record<string, any>): number => {
  const normalized = getNormalizedVariations(variations);
  let total = 0;
  for (const varType in normalized) {
    for (const cond in normalized[varType]) {
      const details = normalized[varType][cond as CardCondition];
      if (details.languages) {
        // Com idiomas detalhados, cada um pode ter preço próprio (ex.: cópia EN
        // custou diferente da PT) - soma por idioma em vez do agregado.
        for (const lang of Object.values(details.languages)) {
          const langPrice = parseUserPrice(lang.price);
          if (lang.quantity > 0 && !isNaN(langPrice)) {
            total += lang.quantity * langPrice;
          }
        }
      } else {
        const price = parseUserPrice(details.price);
        if (details.quantity > 0 && !isNaN(price)) {
          total += details.quantity * price;
        }
      }
    }
  }
  return total;
};

export const getCompleteCardNumber = (card: Card): string => {
  if (card.set && card.set.printedTotal) {
    return `${card.number}/${card.set.printedTotal}`;
  }
  return card.number;
};

// Ordena por coleção (mais nova pra mais antiga, por data de lançamento) e, dentro da mesma
// coleção, por número da carta crescente (numérico, não alfabético - "10" vem depois de "9",
// nunca antes). Usado em qualquer lista de cartas que misture coleções sem ordem própria
// (Pasta de Repetidas, pastas personalizadas, pasta de amigos, link público) - sem isso, a
// ordem vinha da iteração arbitrária de `Object.entries(ownedCards)`, parecendo aleatória.
export const compareCardsByCollectionThenNumber = (
  a: Card,
  b: Card,
  releaseDateBySetId: Record<string, string>
): number => {
  const dateA = releaseDateBySetId[a.set.id] || '';
  const dateB = releaseDateBySetId[b.set.id] || '';
  if (dateA !== dateB) return dateB.localeCompare(dateA);
  if (a.set.id !== b.set.id) return a.set.id.localeCompare(b.set.id);
  return a.number.localeCompare(b.number, undefined, { numeric: true });
};
