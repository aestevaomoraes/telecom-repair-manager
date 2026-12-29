// Avisa as outras abas quando esta salva. É só o aviso: quem impede a
// sobrescrita é a conferência de revisão em storage.js.

const NAME = 'telecom-repair-manager:revision';

export function createTabSync(onRemoteRevision) {
  if ('BroadcastChannel' in window) {
    const channel = new BroadcastChannel(NAME);
    channel.onmessage = (event) => onRemoteRevision(event.data);
    return { announce: (revision) => channel.postMessage(revision) };
  }
  // Sem BroadcastChannel, o evento "storage" do localStorage cumpre o papel.
  window.addEventListener('storage', (event) => {
    if (event.key === NAME && event.newValue) onRemoteRevision(Number(event.newValue));
  });
  return {
    announce: (revision) => {
      try {
        localStorage.setItem(NAME, String(revision));
      } catch {
        // Armazenamento bloqueado: a conferência de revisão continua valendo.
      }
    },
  };
}
