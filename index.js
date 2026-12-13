/**
 * dsh-perf-freeze — host half.
 *
 * 两件事：
 *
 * 1. **挂载行**。浏览器半边是靠扫描**已挂载的 Loader 条目**找 `dsh.client` 声明的，
 *    没有 `cordis.patch.yml` 里那一行，`client.js` 根本不会被下发。
 * 2. **版本与更新路由**。`/perf-freeze/update` 给浏览器半边的「版本更新」页用：
 *    GET 读一次检查结果，POST 开始更新到最新版本。真正的判断与安装交给 DSH 自己的
 *    PluginManager（`listBundles` / `listVersions` / `updateBundle`），这里不碰 registry。
 *
 * 路由注册在可选的 `webServer` 注入里：没有 Web 层（headless、ACP）时插件照常挂载，
 * 只是没有版本页。路由本身沿用 DSH 的默认鉴权（需要已认证的页面），POST 额外要求
 * 一个自定义头，让跨站请求必须先过 CORS 预检。
 */
import { createUpdater } from './update.js'

/** Stable cordis plugin name (must match package.json `name`). */
export const name = 'dsh-perf-freeze'

/** Nothing to inject: this half touches no service at load time. */
export const inject = []

/** Version status: GET reads it, POST starts the update. */
const UPDATE_API = '/perf-freeze/update'

function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** Read one `?fresh=1` flag. */
function queryFlag(req, flag) {
  try {
    return new URL(req.url ?? '/', 'http://dsh.internal').searchParams.get(flag) === '1'
  } catch {
    return false
  }
}

/**
 * Register the version/update route when this composition has a web server.
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  const updater = createUpdater({
    ctx,
    warn: (message) => {
      try {
        ctx.logger?.warn?.(`dsh-perf-freeze: ${message}`)
      } catch {
        // A broken logger must not break a version check.
      }
    },
  })

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: UPDATE_API,
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            sendJson(res, 200, await updater.check({ fresh: queryFlag(req, 'fresh') }))
            return
          }
          if (req.method === 'POST') {
            if (req.headers['x-perf-freeze'] !== '1') {
              sendJson(res, 403, { ok: false, error: 'forbidden' })
              return
            }
            sendJson(res, 200, await updater.start())
            return
          }
          res.statusCode = 405
          res.setHeader('allow', 'GET, POST')
          res.end()
        } catch (error) {
          sendJson(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    }))
  })
}
