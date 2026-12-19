# RBCC 开发约定

- 在本仓库根目录及其子目录内开发。Windows 上的项目根目录为 `D:\HW\RBCC`。在其他环境中使用对应的 Git 工作副本。
- 用 Git 管理源代码、测试、文档和演示用数据。开始工作时查看 `git status`，保留用户已有改动。提交时只纳入本次任务相关的文件。
- 项目方案和需求概要位于 `doc/`。仓库结构与实现进度见根目录 `README.md`。
- 白云 T2 的 Web 入口在 `frontend/src/main.tsx`，接口在 `backend/main.py`。高德用于室外段，航站楼内使用 T2 模型和 PAJP 路线。
- 修改前端后在 `frontend/` 下运行 `pnpm build` 并同步 `dist/`。修改室内模型后运行 `pnpm t2:export` 更新路网，使用 `pnpm t2:export --check` 校验。
- 在仓库根目录运行 `python -m unittest discover -s tests -v`。浏览器及室内模型验证见 `doc/baiyun-t2.md`。
