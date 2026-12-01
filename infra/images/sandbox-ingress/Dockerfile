# 沙箱入口代理：沙箱容器所在的内部网络不通外网，只能访问它。
# 它只放行几条路径：模型、Jev 决策、工具、确认卡转到 model-gateway 的 /run/v1/*（凭临时 Key 计费），
# 云端机器转到 harness 的 /run/v1/machine，其余一律 403。这样沙箱里的代码碰不到任何服务的 /internal 接口。
FROM nginx:1.29.3-alpine
COPY --chmod=755 19-model-gateway.envsh /docker-entrypoint.d/19-model-gateway.envsh
COPY default.conf.template /etc/nginx/templates/default.conf.template
COPY sandbox-proxy.inc /etc/nginx/conf.d/sandbox-proxy.inc
