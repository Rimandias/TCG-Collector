
import React, { useState, useEffect, useMemo, useRef, useDeferredValue, Suspense, lazy } from 'react';
import { User, UserCardData, AppTab, PokemonSet } from './types';
import { fetchCurrentUser, persistUser, logout as clearSession, warmBackend } from './auth';
import { supabase } from './supabaseClient';
import HomeView from './views/HomeView';
import LoginView from './views/LoginView';
import ResetPasswordView from './views/ResetPasswordView';
import BottomNav from './components/BottomNav';
import { ModeInfoModal, AppMode, isModeInfoHidden } from './components/ModeModals';

const TRADES_HELP = [
    "Automaticamente toda carta que tiver mais de uma cópia será incluída numa pasta chamada Pasta de Repetidas. Essa pasta serve para você e seus amigos verem o que você tem disponível para troca.",
    "As cartas registradas no modo full, podem ser qualificadas de acordo com a sua qualidade (NM, SP, MP, HP ou D) e você pode também colocar o valor das cartas.",
    "Você pode enviar o link das suas pastas para que os outros colecionadores vejam sem ter o aplicativo baixado.",
    "As trocas feitas dentro do app, automaticamente removem as cartas que saíram de suas pastas e adicionam as que entraram de acordo com a qualidade, preço e quantidade que o colecionador original colocou.",
    "Você pode criar pastas personalizadas (como por exemplo uma pasta física sua que leva sempre aos eventos ou lojas) dessa forma as outras pessoas ver suas cartas sem mesmo precisar ver a sua pasta física, elas já podem escolher as cartas que querem trocar ou comprar, e você recebe uma notificação de troca ou venda em andamento. Você pode simplesmente receber em dinheiro (fora da plataforma, do jeito que você achar melhor e sem taxas) ou visualizar a pasta do seu amigo pelo app, escolher as cartas que quer e o próprio app já calcula quanto cada um deve pagar ou receber.",
    "IMPORTANTE: As trocas realizadas aqui são feitas exclusivamente diante a presença de outro colecionador, a ideia é agilizar o processo de escolha das cartas e pesquisa de preços, no momento que as trocas forem feitas você deve entregar e/ou receber as cartas. Lembre-se esse aplicativo reflete a sua coleção física de cartas para organizar de forma eficiente o que você possui na vida real.",
];
import { isStandardMode } from './db';

// Home é a tela inicial (precisa estar pronta já no primeiro carregamento); Coleção/Trocas/
// Opções só são abertas quando o usuário troca de aba, então carregar seu código sob demanda
// (em vez de tudo num bundle só) reduz o JS que precisa baixar/parsear pra abrir o app pela
// primeira vez - TradesView sozinha tem ~2000 linhas (é a maior tela do app de longe, e fica
// atrás do gate de premium, então boa parte dos usuários nem chega a precisar dela).
const CollectionView = lazy(() => import('./views/CollectionView'));
const TradesView = lazy(() => import('./views/TradesView'));
const DecksView = lazy(() => import('./views/DecksView'));
const SettingsView = lazy(() => import('./views/SettingsView'));
// Link público de pasta (/f/:token) - página sem login nem menu do app, então nem entra no
// fluxo normal de sessão/abas abaixo; carregada sob demanda porque a esmagadora maioria das
// visitas ao app não passa por um link compartilhado.
const PublicFolderView = lazy(() => import('./views/PublicFolderView'));
// Política de Privacidade (/privacidade) - página estática pública, mesma razão de não entrar
// no fluxo normal de sessão/abas: precisa abrir sem login (é a URL exigida pelo Google Play).
const PrivacyPolicyView = lazy(() => import('./views/PrivacyPolicyView'));

const ViewLoadingFallback: React.FC = () => (
  <div className="flex items-center justify-center h-full py-20">
    <div className="w-8 h-8 border-4 border-[#616895] border-t-transparent rounded-full animate-spin" />
  </div>
);

const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [activeTab, setActiveTab] = useState<AppTab>(AppTab.HOME);
  const [selectedSeries, setSelectedSeries] = useState<string | null>(null);
  const [selectedSet, setSelectedSet] = useState<PokemonSet | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  // O campo de busca fica preso ao valor digitado (nunca trava), mas a filtragem pesada em
  // HomeView (que roda sobre o catálogo inteiro, ~200 coleções) usa esse valor "atrasado" —
  // sem isso, cada tecla digitada refiltrava milhares de cartas de forma síncrona e travava
  // a digitação.
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Alteração mais recente ainda não confirmada como salva no servidor - fica preenchido
  // desde o instante do onUpdateUser até a resposta do PUT chegar, e é a base de tudo que
  // protege contra perda de dado num refresh/fechamento de aba no meio do caminho.
  const pendingUserRef = useRef<User | null>(null);
  const isSavingRef = useRef(false);
  // Último `ownedCards` confirmado como salvo no servidor (ou recém-carregado do GET /me) -
  // é contra isso que persistUser calcula o diff a enviar no próximo salvamento, em vez de
  // mandar a coleção inteira de novo. Só avança depois de um salvamento bem-sucedido (ver
  // flushPendingSave) - numa falha, fica parado no valor antigo, então o próximo diff
  // recalculado a partir dele já inclui tudo que ficou pendente (mesma garantia de nunca
  // perder edição que o app sempre teve, só que operando sobre o diff em vez do estado
  // inteiro).
  const lastSyncedCardsRef = useRef<Record<string, UserCardData>>({});
  const [saveState, setSaveState] = useState<'idle' | 'pending' | 'saving' | 'error'>('idle');
  // Só fica true durante uma navegação que precisou esperar um salvamento em andamento -
  // é o que dispara o popup bloqueante, sem incomodar o usuário nos outros 99% do tempo em
  // que o debounce/flush acontece em segundo plano sem ninguém tentando sair da tela.
  const [blockingSave, setBlockingSave] = useState(false);
  // Popup próprio (texto customizado) pedindo confirmação de saída, disparado quando o
  // usuário tenta recarregar via atalho de teclado (F5/Ctrl+R) enquanto algo ainda está
  // sendo salvo - navegadores não permitem customizar o texto do beforeunload nativo, então
  // esse é o único jeito de perguntar "quer mesmo sair?" com uma mensagem de verdade.
  const [showLeaveConfirm, setShowLeaveConfirm] = useState(false);
  const [modeInfo, setModeInfo] = useState<AppMode | null>(null);
  const showModeInfo = (mode: AppMode) => { if (!isModeInfoHidden(mode)) setModeInfo(mode); };

  // Não usa react-router (o app inteiro navega por estado de aba, nunca por URL) - esse é o
  // único caminho que precisa mesmo de uma URL de verdade, pra poder ser aberto por quem nunca
  // usou o app. Calculado uma vez (a URL não muda durante a vida da SPA).
  const publicFolderToken = useMemo(() => {
    const match = window.location.pathname.match(/^\/f\/([^/]+)\/?$/);
    return match ? decodeURIComponent(match[1]) : null;
  }, []);
  const isPrivacyPolicyRoute = useMemo(() => /^\/privacidade\/?$/.test(window.location.pathname), []);

  useEffect(() => {
    const restoreSession = async () => {
      const savedUser = await fetchCurrentUser();
      if (savedUser) {
        setUser(savedUser);
        lastSyncedCardsRef.current = savedUser.ownedCards;
      }
      setCheckingSession(false);
    };
    restoreSession();

    const { data: listener } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setRecoveryMode(true);
      }
      if (event === 'SIGNED_OUT') {
        setUser(null);
      }
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  // O backend (Render, plano hobby) hiberna depois de ~15min sem requisição. restoreSession
  // acima já acorda ele na abertura do app, mas se o usuário ficar parado numa mesma tela por
  // um tempo longo (só olhando, sem trocar de aba nem editar nada - nenhum dos dois dispara
  // uma requisição nova), o servidor pode voltar a dormir enquanto o app continua aberto. Um
  // ping periódico a cada 10min mantém ele acordado, pra não estourar o timeout de
  // persistUser bem na hora que o usuário finalmente mexe em alguma carta.
  useEffect(() => {
    const interval = setInterval(warmBackend, 10 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  const handleLogin = (userData: User) => {
    setUser(userData);
    lastSyncedCardsRef.current = userData.ownedCards;
  };

  const handleLogout = async () => {
    if (pendingUserRef.current || isSavingRef.current) {
      setBlockingSave(true);
      await flushPendingSave();
      setBlockingSave(false);
    }
    setUser(null);
    await clearSession();
  };

  // Salva de verdade no servidor a alteração mais recente pendente. Chamado tanto pelo timer
  // normal (500ms depois do último onUpdateUser) quanto forçadamente antes de qualquer ponto
  // em que o usuário possa sair da página (troca de aba, aba/janela perdendo foco) - assim o
  // debounce só serve pra agrupar cliques rápidos, nunca pra arriscar perder uma alteração.
  //
  // Se uma edição nova chega ENQUANTO um salvamento anterior ainda está em voo (comum quando
  // o usuário mexe em várias cartas em sequência mais rápido que o round-trip de rede, hoje
  // ~1-3s > os 500ms do debounce), essa chamada aqui sai na hora (guarda contra 2 PUTs ao
  // mesmo tempo) - mas sem o `if (pendingUserRef.current) flushPendingSave()` abaixo, essa
  // edição mais nova ficava esquecida, sem nenhum timer apontando pra ela, até QUALQUER outro
  // gatilho (trocar de app, fazer mais uma edição) disparar um novo flush por acaso - podia
  // levar dezenas de segundos "parada" mesmo a rede estando rápida.
  const flushPendingSave = async () => {
    if (persistTimer.current) {
      clearTimeout(persistTimer.current);
      persistTimer.current = null;
    }
    if (isSavingRef.current) return;
    const toSave = pendingUserRef.current;
    if (!toSave) return;
    pendingUserRef.current = null;
    isSavingRef.current = true;
    setSaveState('saving');
    const saved = await persistUser(toSave, lastSyncedCardsRef.current);
    isSavingRef.current = false;
    if (saved) {
      // Só avança o baseline depois de confirmado - numa falha ele fica parado no valor
      // antigo (ver comentário do lastSyncedCardsRef acima).
      lastSyncedCardsRef.current = toSave.ownedCards;
      if (pendingUserRef.current) {
        // Já tem outra edição mais nova esperando - salva ela em seguida, sem esperar um
        // novo debounce (já sabemos que está desatualizada, esperar só atrasaria à toa).
        flushPendingSave();
      } else {
        setSaveState('idle');
      }
    } else {
      // Falhou - mantém marcado como pendente pra tentar de novo na próxima oportunidade
      // (troca de aba, perda de foco, ou o usuário tentando sair, que aciona o aviso nativo).
      pendingUserRef.current = toSave;
      setSaveState('error');
    }
  };

  const handleUpdateUser = (updatedUser: User) => {
    setUser(updatedUser);
    pendingUserRef.current = updatedUser;
    setSaveState('pending');

    // Agrupa atualizações rápidas (ex: cliques repetidos de +/-) em uma única gravação no servidor
    if (persistTimer.current) clearTimeout(persistTimer.current);
    persistTimer.current = setTimeout(() => {
      flushPendingSave();
    }, 500);
  };

  // Protege contra perda de alteração pendente: aviso nativo do navegador ao tentar fechar/
  // recarregar a página com algo ainda não confirmado como salvo, e salvamento forçado
  // imediato ao perder o foco da aba (troca de app, minimizar, etc) - momento em que o
  // navegador/SO pode suspender a aba sem nunca disparar o beforeunload.
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (pendingUserRef.current || isSavingRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && pendingUserRef.current) {
        flushPendingSave();
      }
    };
    // F5/Ctrl+R/Cmd+R disparam o reload direto do navegador sem chance de mostrar nada -
    // interceptados aqui pra abrir nosso próprio popup com texto de verdade em vez de depender
    // só do aviso genérico (e não customizável) do beforeunload nativo.
    const handleKeyDown = (e: KeyboardEvent) => {
      const isReloadShortcut = e.key === 'F5' || ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R'));
      if (isReloadShortcut && (pendingUserRef.current || isSavingRef.current)) {
        e.preventDefault();
        setShowLeaveConfirm(true);
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Falha de salvamento não fica só esperando o usuário notar o aviso e tocar nele - tenta de
  // novo sozinho depois de alguns segundos, já que a causa mais comum (erro passageiro de rede
  // ou uma corrida no servidor) tende a se resolver numa nova tentativa.
  useEffect(() => {
    if (saveState !== 'error') return;
    const retryTimer = setTimeout(() => {
      flushPendingSave();
    }, 3000);
    return () => clearTimeout(retryTimer);
  }, [saveState]);

  // Troca de aba dentro do app (Home/Coleção/Trocas/Opções) NÃO precisa esperar o salvamento
  // terminar: o timer de debounce (handleUpdateUser) e os listeners de beforeunload/
  // visibilitychange continuam ativos independente de qual aba está visível, já que é tudo
  // estado do mesmo componente React - a troca de aba em si não arrisca perder nada. Bloquear
  // aqui só deixava a navegação lenta toda vez que havia uma edição recente (ex: registrar o
  // idioma de uma carta), sem nenhum ganho real de segurança.
  const handleTabChange = (tab: AppTab) => {
    setActiveTab(tab);
  };

  if (publicFolderToken) {
    return (
      <Suspense
        fallback={
          <div className="flex items-center justify-center h-screen bg-white">
            <div className="w-10 h-10 border-4 border-[#616895] border-t-transparent rounded-full animate-spin" />
          </div>
        }
      >
        <PublicFolderView token={publicFolderToken} />
      </Suspense>
    );
  }

  if (isPrivacyPolicyRoute) {
    return (
      <Suspense
        fallback={
          <div className="flex items-center justify-center h-screen bg-white">
            <div className="w-10 h-10 border-4 border-[#616895] border-t-transparent rounded-full animate-spin" />
          </div>
        }
      >
        <PrivacyPolicyView />
      </Suspense>
    );
  }

  if (checkingSession) {
    return (
      <div className="flex items-center justify-center h-screen bg-white">
        <div className="w-10 h-10 border-4 border-[#616895] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (recoveryMode) {
    return <ResetPasswordView onDone={() => setRecoveryMode(false)} />;
  }

  if (!user) {
    return <LoginView onLogin={handleLogin} />;
  }

  const renderContent = () => {
    switch (activeTab) {
      case AppTab.HOME:
        return (
          <HomeView 
            user={user} 
            onUpdateUser={handleUpdateUser}
            selectedSeries={selectedSeries}
            setSelectedSeries={setSelectedSeries}
            selectedSet={selectedSet}
            setSelectedSet={setSelectedSet}
            searchQuery={deferredSearchQuery}
            setSearchQuery={setSearchQuery}
          />
        );
      case AppTab.COLLECTION:
        return (
          <Suspense fallback={<ViewLoadingFallback />}>
            <CollectionView user={user} />
          </Suspense>
        );
      case AppTab.TRADES:
        return (
          <Suspense fallback={<ViewLoadingFallback />}>
            {isStandardMode(user) ? (
              <div className="px-6 pt-8 text-center space-y-3 animate-in fade-in duration-500">
                <h2 className="text-2xl text-slate-800">Trocas</h2>
                <p className="text-slate-400 text-xs">As Trocas só funcionam no Full Mode, que registra quantidade, qualidade, idioma e preço de cada carta.</p>
                <button
                  onClick={() => { handleUpdateUser({ ...user, appMode: 'full' }); showModeInfo('full'); }}
                  className="px-5 py-2.5 bg-[#616895] text-white text-sm rounded-md"
                >
                  Mudar para o Full Mode
                </button>
                <div className="text-left pt-4 space-y-2">
                  <h3 className="text-sm font-semibold text-slate-700">Como funcionam as Trocas?</h3>
                  {TRADES_HELP.map((text, i) => (
                    <p key={i} className="text-xs text-slate-500 leading-relaxed">{i + 1} - {text}</p>
                  ))}
                </div>
              </div>
            ) : (
              <TradesView user={user} onUpdateUser={handleUpdateUser} />
            )}
          </Suspense>
        );
      case AppTab.DECKS:
        return (
          <Suspense fallback={<ViewLoadingFallback />}>
            <DecksView user={user} onUpdateUser={handleUpdateUser} />
          </Suspense>
        );
      case AppTab.SETTINGS:
        return (
          <Suspense fallback={<ViewLoadingFallback />}>
            <SettingsView user={user} onUpdateUser={handleUpdateUser} onLogout={handleLogout} />
          </Suspense>
        );
      default:
        return (
          <HomeView 
            user={user} 
            onUpdateUser={handleUpdateUser}
            selectedSeries={selectedSeries}
            setSelectedSeries={setSelectedSeries}
            selectedSet={selectedSet}
            setSelectedSet={setSelectedSet}
            searchQuery={deferredSearchQuery}
            setSearchQuery={setSearchQuery}
          />
        );
    }
  };

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-white">
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md px-4 py-3 flex items-center gap-3 shadow-[var(--shadow-header)] flex-shrink-0">
        {/* Static Left Icon Container (w-10) */}
        <div className="w-10 h-10 flex items-center justify-center flex-shrink-0">
          {activeTab !== AppTab.HOME || selectedSeries || selectedSet ? (
            <button
              onClick={() => {
                if (selectedSet) {
                  setSelectedSet(null);
                  setSearchQuery('');
                } else if (selectedSeries) {
                  setSelectedSeries(null);
                  setSearchQuery('');
                } else {
                  handleTabChange(AppTab.HOME);
                }
              }}
              className="p-2 text-slate-500 hover:text-slate-800 transition-colors bg-[var(--color-surface)] rounded-md border border-[var(--color-border)] flex items-center justify-center w-9 h-9"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="m15 18-6-6 6-6"/>
              </svg>
            </button>
          ) : (
            <div className="w-6 h-6 rounded-full border-2 border-slate-800 bg-white relative flex items-center justify-center overflow-hidden">
              <div className="absolute top-0 left-0 right-0 h-[10px] bg-red-500"></div>
              <div className="absolute top-[9px] left-0 right-0 h-[2px] bg-slate-800"></div>
              <div className="w-2.5 h-2.5 rounded-full border border-slate-800 bg-white z-10"></div>
            </div>
          )}
        </div>

        {/* Static Middle Search Bar Container (flex-1) */}
        <div className="flex-1 relative">
          <input 
            type="text" 
            placeholder={
              activeTab !== AppTab.HOME
                ? "Buscar carta..."
                : selectedSet
                  ? `Buscar em ${selectedSet.name}...`
                  : selectedSeries
                    ? `Buscar em ${selectedSeries}...`
                    : "Buscar carta..."
            }
            value={searchQuery}
            onChange={(e) => {
              const val = e.target.value;
              setSearchQuery(val);
              if (activeTab !== AppTab.HOME) {
                setSelectedSet(null);
                setSelectedSeries(null);
                handleTabChange(AppTab.HOME);
              }
            }}
            className="w-full bg-[var(--color-surface)] border border-[var(--color-border)] rounded-md pl-9 pr-8 py-2 text-xs text-[var(--color-text-muted)] outline-none focus:ring-1 focus:ring-[var(--color-primary)] focus:bg-white transition-all"
          />
          <div className="absolute left-2.5 top-2.5 text-slate-400">
            <svg xmlns="http://www.w3.org/2000/svg" className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          </div>
          {searchQuery && (
            <button 
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
            </button>
          )}
        </div>

        {/* Static Right Avatar Container (w-10) */}
        <div className="w-10 h-10 flex items-center justify-center flex-shrink-0">
          <img src={user.avatarUrl} alt="User" className="w-8 h-8 rounded-full bg-slate-100 object-cover border border-slate-200" />
        </div>
      </header>

      {/* Toggle Full / Standard: troca o modo (salvo no perfil) e explica o modo escolhido. */}
      <div className="flex-shrink-0 px-4 py-1.5 bg-white border-b border-slate-100">
        <div className="flex bg-[var(--color-surface)] p-0.5 rounded-md border border-[var(--color-border)]">
          {([['full', 'Full mode'], ['standard', 'Standard mode']] as [AppMode, string][]).map(([mode, label]) => (
            <button
              key={mode}
              onClick={() => {
                if ((user.appMode || 'full') !== mode) handleUpdateUser({ ...user, appMode: mode });
                showModeInfo(mode);
              }}
              className={`flex-1 py-1.5 rounded-sm text-[11px] transition-all ${(user.appMode || 'full') === mode ? 'bg-white text-[var(--color-primary)] shadow-[var(--shadow-tab)] font-medium' : 'text-[var(--color-text-muted)]'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {modeInfo && <ModeInfoModal mode={modeInfo} onClose={() => setModeInfo(null)} />}

      {/* md:px-32 dá ~128px de respiro nas laterais no desktop, sem mexer no header nem no
          menu inferior (ambos fora deste elemento) - no mobile fica sem padding extra, igual
          a antes. */}
      <main className="flex-1 overflow-y-auto pb-16 md:px-32">
        {renderContent()}
      </main>

      {blockingSave && (
        <div className="fixed inset-0 z-[100] bg-black/40 flex items-center justify-center px-6">
          <div className="bg-white rounded-2xl shadow-xl px-6 py-5 flex flex-col items-center gap-3 max-w-xs text-center">
            <span className="w-8 h-8 border-4 border-[#616895] border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-semibold text-slate-700">Salvando alterações...</p>
            <p className="text-xs text-slate-400">Aguarde um instante antes de continuar, para não perder o que você acabou de mudar.</p>
          </div>
        </div>
      )}

      {showLeaveConfirm && (
        <div className="fixed inset-0 z-[110] bg-black/50 flex items-center justify-center px-6">
          <div className="bg-white rounded-2xl shadow-xl px-6 py-5 flex flex-col items-center gap-3 max-w-xs text-center">
            <span className="w-8 h-8 border-4 border-amber-400 border-t-transparent rounded-full animate-spin" />
            <p className="text-sm font-semibold text-slate-700">Suas atualizações ainda estão sendo salvas.</p>
            <p className="text-xs text-slate-400">Se sair ou atualizar a página agora, a alteração mais recente pode não ser salva. Quer mesmo sair?</p>
            <div className="flex gap-2 w-full mt-1">
              <button
                onClick={() => setShowLeaveConfirm(false)}
                className="flex-1 bg-[#616895] text-white text-xs font-semibold py-2 rounded-xl hover:bg-[#575d87] transition-colors"
              >
                Continuar aguardando
              </button>
              <button
                onClick={() => window.location.reload()}
                className="flex-1 bg-slate-50 text-slate-500 text-xs font-semibold py-2 rounded-xl border border-slate-200 hover:bg-slate-100 transition-colors"
              >
                Sair mesmo assim
              </button>
            </div>
          </div>
        </div>
      )}

      {saveState !== 'idle' && (
        <div className="fixed bottom-16 left-0 right-0 z-50 flex justify-center px-4 pointer-events-none">
          <div
            onClick={saveState === 'error' ? () => flushPendingSave() : undefined}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-[10px] font-semibold shadow-lg border pointer-events-auto ${
              saveState === 'error'
                ? 'bg-red-50 border-red-200 text-red-600 cursor-pointer'
                : 'bg-white border-slate-200 text-slate-500'
            }`}
          >
            {saveState !== 'error' && (
              <span className="w-2.5 h-2.5 border-2 border-[#616895] border-t-transparent rounded-full animate-spin" />
            )}
            {saveState === 'pending' && 'Salvando alterações...'}
            {saveState === 'saving' && 'Salvando alterações...'}
            {saveState === 'error' && 'Erro ao salvar - toque para tentar de novo'}
          </div>
        </div>
      )}

      <BottomNav activeTab={activeTab} setActiveTab={handleTabChange} />
    </div>
  );
};

export default App;
