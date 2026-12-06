// 外壳最底下那一层（AppShell 放的空 div）：页面想整屏换底（群页的光）时把自己的底挂到这里，而不是挂在页面里面。
// 页面那一块换页时会做过渡（view-transition-name 让它自成一层），挂在里面的 fixed 底会盖住侧栏。
import { createContext } from 'react';

export const BackdropContext = createContext<HTMLElement | null>(null);
