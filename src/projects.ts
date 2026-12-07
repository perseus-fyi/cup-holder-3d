import { defaultParams, type CoasterParams } from './types';

interface Project {
  params: CoasterParams;
  fonts: { key: string; label: string; data: string }[];
}

const prefix = 'cup-holder-3d:project:v1:';
const activeKey = 'cup-holder-3d:active:v1';

export function initProjects() {
  const selector = document.querySelector<HTMLSelectElement>('#project-list')!;
  const nameInput = document.querySelector<HTMLInputElement>('#project-name')!;
  const message = document.querySelector<HTMLElement>('#project-status')!;
  let name = 'Мой костер';
  let project: Project = { params: defaultParams(), fonts: [] };
  let dirty = false;
  let timer = 0;

  function list() {
    const names = Object.keys(localStorage)
      .filter(key => key.startsWith(prefix))
      .map(key => key.slice(prefix.length));
    if (!names.includes(name)) names.push(name);
    selector.replaceChildren(...names.sort((a, b) => a.localeCompare(b, 'ru')).map(n => new Option(n, n)));
    selector.value = name;
  }

  try {
    name = localStorage.getItem(activeKey) || name;
    const raw = localStorage.getItem(prefix + name);
    if (raw !== null) {
      const saved: Project = JSON.parse(raw);
      if (!saved.params?.feet || !saved.params.rim || !saved.params.bottomText || !saved.params.bottomText2 ||
          !Array.isArray(saved.fonts)) throw new Error('Invalid project');
      saved.params.hangingHole ??= defaultParams().hangingHole;
      project = saved;
    }
    list();
  } catch {
    // Оставляем старую запись для восстановления.
    name = 'Костер ' + new Date().toISOString();
    selector.replaceChildren(new Option(name, name));
    message.textContent = 'Не удалось прочитать проекты. Открыт новый костер.';
  }

  nameInput.value = name;

  function flush() {
    clearTimeout(timer);
    if (!dirty) return true;
    try {
      localStorage.setItem(prefix + name, JSON.stringify(project));
      localStorage.setItem(activeKey, name);
      dirty = false;
      message.textContent = `Проект «${name}» сохранён в этом браузере`;
      return true;
    } catch {
      message.textContent = 'Изменения не сохранены. Проверьте доступ и свободное место в хранилище браузера.';
      return false;
    }
  }

  function changed() {
    dirty = true;
    clearTimeout(timer);
    timer = window.setTimeout(flush, 300);
    message.textContent = 'Сохранение…';
  }

  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });

  selector.onchange = () => {
    const next = selector.value;
    selector.value = name;
    if (!flush()) return;
    try {
      localStorage.setItem(activeKey, next);
      window.location.reload();
    } catch {
      message.textContent = 'Не удалось открыть проект в хранилище браузера.';
    }
  };

  document.querySelector<HTMLFormElement>('#save-project')!.onsubmit = event => {
    event.preventDefault();
    const next = nameInput.value.trim();
    if (!next) {
      message.textContent = 'Введите название проекта.';
      nameInput.focus();
      return;
    }
    if (next === name) {
      dirty = true;
      if (flush()) nameInput.value = name;
      return;
    }
    try {
      if (localStorage.getItem(prefix + next) !== null) {
        message.textContent = 'Такое название уже занято. Откройте проект из списка или выберите другое название.';
        return;
      }
      if (!flush()) return;
      localStorage.setItem(prefix + next, JSON.stringify(project));
      localStorage.setItem(activeKey, next);
      name = next;
      nameInput.value = next;
      list();
      message.textContent = `Проект «${name}» сохранён в этом браузере`;
    } catch {
      message.textContent = 'Не удалось сохранить проект в хранилище браузера.';
    }
  };

  return { project, changed };
}
