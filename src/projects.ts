import { defaultParams, type CoasterParams } from './types';
import { activeKey, openProjectStorage, projectPrefix } from './project-storage';

interface Project {
  params: CoasterParams;
  fonts: { key: string; label: string; data: string }[];
}

function storageError(error: unknown) {
  switch ((error as DOMException | null)?.name) {
    case 'ConstraintError': return 'Такое название уже занято. Выберите другое название.';
    case 'QuotaExceededError': return 'В хранилище браузера закончилось место. Освободите место и повторите сохранение.';
    case 'SecurityError':
    case 'NotAllowedError': return 'Браузер заблокировал сохранение. Разрешите этому сайту хранить данные.';
    default: return 'Не удалось сохранить проект. Попробуйте ещё раз.';
  }
}

export async function initProjects() {
  const selector = document.querySelector<HTMLSelectElement>('#project-list')!;
  const nameInput = document.querySelector<HTMLInputElement>('#project-name')!;
  const form = document.querySelector<HTMLFormElement>('#save-project')!;
  const submit = form.querySelector('button')!;
  const message = document.querySelector<HTMLElement>('#project-status')!;
  let name = 'Мой костер';
  let project: Project = { params: defaultParams(), fonts: [] };
  let storage: Awaited<ReturnType<typeof openProjectStorage>> | undefined;
  let names: string[] = [];
  let revision = 0;
  let savedRevision = 0;

  function list() {
    if (!names.includes(name)) names.push(name);
    selector.replaceChildren(...names.sort((a, b) => a.localeCompare(b, 'ru')).map(n => new Option(n, n)));
    selector.value = name;
    nameInput.value = name;
  }

  try {
    storage = await openProjectStorage();
    names = (await storage.keys()).filter((k): k is string => typeof k === 'string' && k.startsWith(projectPrefix))
      .map(k => k.slice(projectPrefix.length));
    name = await storage.read<string>(activeKey) || name;
    const raw = await storage.read<Project | string>(projectPrefix + name);
    if (raw !== undefined) {
      const saved: Project = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!saved.params?.feet || !saved.params.rim || !saved.params.bottomText || !saved.params.bottomText2 ||
          !Array.isArray(saved.fonts)) throw new Error('Invalid project');
      saved.params.hangingHole ??= defaultParams().hangingHole;
      project = saved;
    }
  } catch (error) {
    console.error(error);
    name = 'Костер ' + new Date().toISOString();
    message.textContent = storage ? 'Не удалось прочитать проект. Открыт новый костер.' : storageError(error);
  }
  list();

  async function save(next = name, force = false): Promise<boolean> {
    const version = revision;
    const copy = next !== name;
    if (!force && version === savedRevision) return true;
    try {
      storage ??= await openProjectStorage();
      await storage.write(next, project, {
        create: copy,
        previous: copy && version !== savedRevision ? name : undefined,
        select: force,
      });
      savedRevision = version;
      if (copy) {
        name = next;
        list();
        if (revision !== version) return save(name, true);
      }
      if (revision === version) message.textContent = `Проект «${name}» сохранён в этом браузере`;
      return true;
    } catch (error) {
      console.error(error);
      message.textContent = storageError(error);
      return false;
    }
  }

  function changed() {
    revision++;
    message.textContent = 'Сохранение…';
    void save();
  }

  window.addEventListener('pagehide', () => save());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void save();
  });

  async function action(run: () => Promise<void>) {
    selector.disabled = submit.disabled = true;
    try {
      await run();
    } finally {
      selector.disabled = submit.disabled = false;
    }
  }

  selector.onchange = () => action(async () => {
    const next = selector.value;
    selector.value = name;
    if (!await save() || !storage) return;
    try {
      await storage.write(next);
      window.location.reload();
    } catch (error) {
      message.textContent = storageError(error);
    }
  });

  form.onsubmit = event => {
    event.preventDefault();
    const next = nameInput.value.trim();
    if (!next) {
      message.textContent = 'Введите название проекта.';
      nameInput.focus();
      return;
    }
    void action(async () => { if (await save(next, true)) nameInput.value = name; });
  };

  return { project, changed };
}
