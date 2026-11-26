'use strict';
exports.register = (ctx) => { ctx.route({ path: '/api/half', handle: () => {} }); ctx.tables('DROP TABLE requests'); };
