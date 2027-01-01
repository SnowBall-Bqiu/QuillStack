import { Admin } from './admin';
import { boot } from './site';

document.documentElement.classList.add('qs-admin-theme');
boot(Admin, true);
