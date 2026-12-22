@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist "START_HERE.md" goto missing
where claude >nul 2>&1 || goto missing
echo VultorStudio - confira a conta, o modelo e o modo automatico no inicio.
call claude --permission-mode auto --effort max "Leia START_HERE.md e CLAUDE.md nesta pasta. Execute o MVP completo agora seguindo PLAN.md e SPEC.md. Retome pelo reports/STATE.md se existir. Implemente, rode, inspecione, valide, corrija e repita ate cumprir ACCEPTANCE_CRITERIA.md. Avance em tudo que for viavel sem esperar por decisoes rotineiras. Entregue a build e reports/MORNING.md. Nao pare no plano."
set "rc=%errorlevel%"
if not "%rc%"=="0" echo Consulte START_HERE.md para iniciar na sessao disponivel e retomar.
goto finish
:missing
echo Confira a extracao completa e se claude esta no PATH. Consulte START_HERE.md.
set "rc=1"
:finish
popd
pause
exit /b %rc%
