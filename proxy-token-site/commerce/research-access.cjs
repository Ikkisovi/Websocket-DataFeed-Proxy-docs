'use strict';
// Research reports are included from the Basic plan up. The effective role comes from the
// subscription projection, so an expired plan reads as free and is locked out.
const DEFAULT_ROLES = ['basic', 'value', 'standard', 'premium', 'trial', 'test', 'unrestricted'];

// Pages that need a higher paid plan than the Basic default. The longest matching prefix wins;
// RESEARCH_ALLOWED_ROLES still narrows every page.
const PATH_RULES = Object.freeze([
  Object.freeze({ prefix: '/reports/wq-simulation', plan: 'standard', roles: Object.freeze(['standard', 'premium', 'test', 'unrestricted']) }),
]);

function allowedRoles(env = process.env) {
  const configured = String(env.RESEARCH_ALLOWED_ROLES || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  return new Set(configured.length ? configured : DEFAULT_ROLES);
}

function ruleFor(pathname) {
  const p = String(pathname || '');
  return PATH_RULES.filter(r => p === r.prefix || p.startsWith(r.prefix + '/'))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0] || null;
}

function requiredPlan(pathname) {
  const rule = ruleFor(pathname);
  return rule ? rule.plan : 'basic';
}

function evaluate(role, env = process.env, pathname = '') {
  const normalized = String(role || '').trim().toLowerCase() || 'free';
  const base = allowedRoles(env);
  const rule = ruleFor(pathname);
  const allowed = base.has(normalized) && (!rule || rule.roles.includes(normalized));
  return { allowed, role: normalized, required: rule ? rule.plan : 'basic' };
}

module.exports = { DEFAULT_ROLES, PATH_RULES, allowedRoles, requiredPlan, evaluate };
